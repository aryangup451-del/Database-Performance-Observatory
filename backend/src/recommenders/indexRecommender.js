const { stripCommentsAndLiterals } = require('../utils/sqlGuard');

const SQL_RESERVED = new Set([
    'WHERE', 'JOIN', 'INNER', 'LEFT', 'RIGHT', 'FULL', 'CROSS', 'NATURAL',
    'ON', 'USING', 'GROUP', 'ORDER', 'HAVING', 'LIMIT', 'OFFSET', 'FETCH',
    'UNION', 'INTERSECT', 'EXCEPT', 'FOR', 'WINDOW', 'AS', 'AND', 'OR', 'NOT',
    'ASC', 'DESC', 'NULLS', 'FIRST', 'LAST', 'BY'
]);

const NON_SARGABLE_FUNCS = new Set([
    'YEAR', 'MONTH', 'DAY', 'DATE', 'LOWER', 'UPPER', 'TRIM', 'LTRIM', 'RTRIM',
    'SUBSTR', 'SUBSTRING', 'COALESCE', 'IFNULL', 'NVL', 'CAST', 'CONVERT', 'ABS'
]);

function extractPrimaryTable(sanitizedSql) {
    const m = sanitizedSql.match(/\bFROM\s+([a-zA-Z_][\w.]*)(?:\s+(?:AS\s+)?([a-zA-Z_]\w*))?/i);
    if (!m) return { table: null, alias: null };
    const rawTable = m[1].includes('.') ? m[1].split('.').pop() : m[1];
    const candidateAlias = m[2] && !SQL_RESERVED.has(m[2].toUpperCase()) ? m[2] : null;
    return { table: rawTable, alias: candidateAlias };
}

function normalizeColumnRef(rawCol, table, alias) {
    if (!rawCol) return null;
    const cleaned = rawCol.trim().replace(/^[`"\[]|[`"\]]$/g, '');
    if (!cleaned.includes('.')) {
        return /^[a-zA-Z_]\w*$/.test(cleaned) && !SQL_RESERVED.has(cleaned.toUpperCase()) ? cleaned : null;
    }
    const [prefix, col] = cleaned.split('.');
    const cleanPrefix = prefix.replace(/^[`"\[]|[`"\]]$/g, '');
    const cleanCol = col.replace(/^[`"\[]|[`"\]]$/g, '');
    if (
        (table && cleanPrefix.toLowerCase() === table.toLowerCase()) ||
        (alias && cleanPrefix.toLowerCase() === alias.toLowerCase())
    ) {
        return /^[a-zA-Z_]\w*$/.test(cleanCol) ? cleanCol : null;
    }
    return null;
}

function parseQueryClauses(queryText) {
    let sanitized;
    try {
        sanitized = stripCommentsAndLiterals(queryText);
    } catch (_) {
        sanitized = queryText;
    }

    const { table, alias } = extractPrimaryTable(sanitized);

    const whereMatch = sanitized.match(/\bWHERE\b([\s\S]*?)(?:\bGROUP\s+BY\b|\bORDER\s+BY\b|\bHAVING\b|\bLIMIT\b|\bFETCH\b|;|$)/i);
    const whereClause = whereMatch ? whereMatch[1] : '';

    const orderMatch = sanitized.match(/\bORDER\s+BY\b([\s\S]*?)(?:\bLIMIT\b|\bOFFSET\b|\bFETCH\b|;|$)/i);
    const orderClause = orderMatch ? orderMatch[1] : '';

    const equalityCols = [];
    const rangeCols = [];
    const sortCols = [];
    const nonSargable = [];

    if (whereClause) {
        // Detect non-sargable function calls wrapping columns in WHERE
        const fnMatches = whereClause.matchAll(/\b([a-zA-Z_]\w*)\s*\(\s*([a-zA-Z_][\w.]*)/g);
        for (const fm of fnMatches) {
            const fnName = fm[1].toUpperCase();
            if (NON_SARGABLE_FUNCS.has(fnName)) {
                const col = normalizeColumnRef(fm[2], table, alias) || fm[2];
                nonSargable.push({ fn: fnName, column: col });
            }
        }

        // Split top-level conjunctive predicates
        const parts = whereClause.split(/\bAND\b/i);
        for (const rawPart of parts) {
            const part = rawPart.trim();
            if (!part) continue;

            // Equality: col = val, col IN (...), col IS NULL
            const eqMatch = part.match(/^([a-zA-Z_`"\[]+[\w.`"\]]*)\s*(?:=|\bIN\s*\(|\bIS\s+NULL\b)/i);
            if (eqMatch && !/[<>!]/.test(part.slice(eqMatch[1].length, eqMatch[0].length))) {
                const col = normalizeColumnRef(eqMatch[1], table, alias);
                if (col && !equalityCols.includes(col)) equalityCols.push(col);
                continue;
            }

            // Range: col > / >= / < / <= / BETWEEN
            const rangeMatch = part.match(/^([a-zA-Z_`"\[]+[\w.`"\]]*)\s*(?:>=|<=|>|<|\bBETWEEN\b)/i);
            if (rangeMatch) {
                const col = normalizeColumnRef(rangeMatch[1], table, alias);
                if (col && !equalityCols.includes(col) && !rangeCols.includes(col)) {
                    rangeCols.push(col);
                }
            }
        }
    }

    if (orderClause) {
        for (const item of orderClause.split(',')) {
            const tok = item.trim().split(/\s+/)[0];
            const col = normalizeColumnRef(tok, table, alias);
            if (col && !equalityCols.includes(col) && !sortCols.includes(col)) {
                sortCols.push(col);
            }
        }
    }

    // B-tree ESR rule: Equality -> Sort -> Range (cap at 4 columns)
    const esrColumns = [];
    for (const col of [...equalityCols, ...sortCols, ...rangeCols]) {
        if (!esrColumns.includes(col) && esrColumns.length < 4) {
            esrColumns.push(col);
        }
    }

    const hasLeadingWildcard = /\bLIKE\s+['"]%/i.test(queryText);
    const hasSelectStar = /^\s*(?:\/\*[\s\S]*?\*\/\s*|--[^\n]*\n\s*)*SELECT\s+\*/i.test(queryText);

    return {
        table,
        esrColumns,
        nonSargable,
        hasLeadingWildcard,
        hasSelectStar
    };
}

function shouldRecommendIndex(engine, norm) {
    if (!norm || norm.scan_type !== 'Full Table Scan') return false;
    // SQLite EXPLAIN QUERY PLAN does not emit row estimates; other engines report rows_scanned.
    if (engine === 'sqlite') return true;
    if (typeof norm.rows_scanned === 'number' && norm.rows_scanned > 100) return true;
    return false;
}

class IndexRecommender {
    static recommend(queryText, mysqlNorm, pgNorm, allNorms = null) {
        if (!queryText || typeof queryText !== 'string') return [];

        const recommendations = [];
        const parsed = parseQueryClauses(queryText);

        const normsByEngine = allNorms || {
            mysql: mysqlNorm,
            postgresql: pgNorm
        };

        let anyFullScan = false;

        for (const [engine, norm] of Object.entries(normsByEngine)) {
            if (!shouldRecommendIndex(engine, norm)) continue;
            anyFullScan = true;

            let suggestion;
            if (parsed.table && parsed.esrColumns.length > 0) {
                const idxName = `idx_${parsed.table}_${parsed.esrColumns.join('_')}`.slice(0, 60);
                suggestion = `CREATE INDEX ${idxName} ON ${parsed.table}(${parsed.esrColumns.join(', ')});`;
            } else {
                suggestion = `Consider creating an index to avoid a Full Table Scan on ${engine}.`;
            }

            recommendations.push({
                type: 'create_index',
                database: engine,
                columns: parsed.esrColumns,
                suggestion
            });
        }

        if (parsed.hasLeadingWildcard) {
            recommendations.push({
                type: 'leading_wildcard',
                database: 'all',
                suggestion: 'Leading wildcard LIKE (\'%...\') prevents B-tree prefix seeks; consider a full-text or trigram index.'
            });
        }

        for (const item of parsed.nonSargable) {
            recommendations.push({
                type: 'non_sargable_predicate',
                database: 'all',
                suggestion: `Wrapping ${item.column} in ${item.fn}() disables standard index lookups; rewrite as a direct range predicate or add an expression index.`
            });
        }

        if (parsed.hasSelectStar && anyFullScan) {
            recommendations.push({
                type: 'select_star_full_scan',
                database: 'all',
                suggestion: 'Project only required columns instead of SELECT * on large scans to reduce I/O and allow covering index scans.'
            });
        }

        return recommendations;
    }
}

module.exports = IndexRecommender;
