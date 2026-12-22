function stripCommentsAndLiterals(sql) {
    let out = '';
    let i = 0;
    const len = sql.length;

    while (i < len) {
        const ch = sql[i];
        const next = sql[i + 1];

        // Line comment: -- ... \n
        if (ch === '-' && next === '-') {
            i += 2;
            while (i < len && sql[i] !== '\n') i++;
            out += ' ';
            continue;
        }

        // Block comment: /* ... */
        if (ch === '/' && next === '*') {
            const closeIdx = sql.indexOf('*/', i + 2);
            if (closeIdx === -1) {
                throw new Error('Malformed SQL: unclosed block comment.');
            }
            i = closeIdx + 2;
            out += ' ';
            continue;
        }

        // Quoted literals or identifiers: '...', "...", `...`
        if (ch === '\'' || ch === '"' || ch === '`') {
            const quote = ch;
            i++;
            let closed = false;
            while (i < len) {
                if (sql[i] === '\\') {
                    i += 2;
                    continue;
                }
                if (sql[i] === quote) {
                    if (sql[i + 1] === quote) {
                        i += 2;
                        continue;
                    }
                    i++;
                    closed = true;
                    break;
                }
                i++;
            }
            if (!closed) {
                throw new Error('Malformed SQL: unclosed string or identifier literal.');
            }
            out += quote === '\'' ? "'__STR__'" : '__IDENT__';
            continue;
        }

        out += ch;
        i++;
    }

    return out;
}

const FORBIDDEN_WRITE_KEYWORDS = new Set([
    'INSERT', 'UPDATE', 'DELETE', 'DROP', 'ALTER', 'TRUNCATE',
    'CREATE', 'REPLACE', 'MERGE', 'GRANT', 'REVOKE',
    'EXEC', 'EXECUTE', 'CALL', 'PRAGMA', 'ATTACH', 'DETACH', 'COPY'
]);

function blockUnsafeQueries(sql) {
    if (!sql || typeof sql !== 'string' || !sql.trim()) {
        throw new Error('Valid query string required.');
    }

    const sanitized = stripCommentsAndLiterals(sql).trim();
    if (!sanitized) {
        throw new Error('Query contains no executable SQL statement.');
    }

    // Allow at most one trailing semicolon; reject stacked statements.
    const withoutTrailingSemi = sanitized.replace(/;\s*$/, '').trim();
    if (!withoutTrailingSemi || withoutTrailingSemi.includes(';')) {
        throw new Error('Multi-statement SQL queries are not allowed.');
    }

    const upper = withoutTrailingSemi.toUpperCase();
    const tokens = upper.match(/[A-Z_]+/g) || [];
    if (tokens.length === 0) {
        throw new Error('Only read-only SELECT, WITH, or EXPLAIN queries are allowed.');
    }

    const first = tokens[0];
    if (first !== 'SELECT' && first !== 'EXPLAIN' && first !== 'WITH') {
        throw new Error('Only SELECT queries are allowed.');
    }

    if (first === 'WITH' && !tokens.includes('SELECT')) {
        throw new Error('CTE queries must execute a read-only SELECT.');
    }

    if (/\bINTO\s+(OUTFILE|DUMPFILE)\b/.test(upper)) {
        throw new Error('File export clauses (INTO OUTFILE/DUMPFILE) are not allowed.');
    }

    if (/\b(FOR\s+UPDATE|FOR\s+SHARE|LOCK\s+IN\s+SHARE\s+MODE)\b/.test(upper)) {
        throw new Error('Row-locking SELECT clauses are not allowed.');
    }

    for (const tok of tokens) {
        if (FORBIDDEN_WRITE_KEYWORDS.has(tok)) {
            throw new Error(`Disallowed SQL keyword in read-only mode: ${tok}`);
        }
    }

    return true;
}

module.exports = {
    blockUnsafeQueries,
    stripCommentsAndLiterals
};
