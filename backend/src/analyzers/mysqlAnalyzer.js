function mapAccessType(accessType) {
    if (accessType === 'ALL') return 'Full Table Scan';
    if (accessType === 'index') return 'Full Index Scan';
    if (accessType === 'range') return 'Index Range Scan';
    if (accessType === 'ref' || accessType === 'eq_ref' || accessType === 'const' || accessType === 'system') {
        return 'Index Lookup';
    }
    return accessType || 'Unknown';
}

function analyzeMySQLFamilyPlan(rawPlan) {
    if (!rawPlan || !rawPlan.query_block) return null;

    const tables = [];
    let usingFilesort = false;

    function walk(node) {
        if (!node || typeof node !== 'object') return;
        if (node.using_filesort) usingFilesort = true;

        if (node.table && typeof node.table === 'object') {
            tables.push(node.table);
        }
        if (Array.isArray(node.nested_loop)) {
            for (const step of node.nested_loop) walk(step);
        }
        for (const wrapperKey of [
            'ordering_operation',
            'grouping_operation',
            'duplicates_removal',
            'materialized_from_subquery',
            'query_block'
        ]) {
            if (node[wrapperKey] && typeof node[wrapperKey] === 'object') {
                walk(node[wrapperKey]);
            }
        }
    }

    walk(rawPlan.query_block);

    if (tables.length === 0) {
        return { scan_type: 'Unknown', rows_scanned: 0, index_used: null, using_filesort: usingFilesort };
    }

    let estimatedRows = 0;
    const indexes = [];
    let hasFullScan = false;

    for (const tbl of tables) {
        const access = tbl.access_type || tbl.type;
        if (access === 'ALL') hasFullScan = true;
        if (tbl.key) indexes.push(tbl.key);
        estimatedRows += tbl.rows_examined_per_scan || tbl.rows_produced_per_join || tbl.rows || 0;
    }

    let scan_type;
    if (hasFullScan) {
        scan_type = 'Full Table Scan';
    } else if (tables.length > 1) {
        scan_type = 'Nested Loop Join';
    } else {
        scan_type = mapAccessType(tables[0].access_type || tables[0].type);
    }

    return {
        scan_type,
        rows_scanned: estimatedRows,
        index_used: indexes.length > 0 ? indexes[0] : null,
        using_filesort: usingFilesort
    };
}

class MySQLAnalyzer {
    static analyze(rawPlan) {
        return analyzeMySQLFamilyPlan(rawPlan);
    }
}

MySQLAnalyzer.analyzeMySQLFamilyPlan = analyzeMySQLFamilyPlan;
module.exports = MySQLAnalyzer;
