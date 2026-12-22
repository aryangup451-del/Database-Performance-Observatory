class PostgresAnalyzer {
    static analyze(rawPlan) {
        const planRoot = Array.isArray(rawPlan) ? rawPlan[0]?.Plan : rawPlan?.Plan;
        if (!planRoot) return null;

        const leafScans = [];
        const indexes = [];
        let hasSort = false;
        let joinType = null;

        function walk(node) {
            if (!node || typeof node !== 'object') return;
            const nodeType = node['Node Type'] || '';

            if (nodeType === 'Sort') hasSort = true;
            if (nodeType.includes('Join') || nodeType === 'Nested Loop') {
                if (!joinType) joinType = nodeType;
            }
            if (node['Index Name']) {
                indexes.push(node['Index Name']);
            }

            if (
                nodeType === 'Seq Scan' ||
                nodeType === 'Index Scan' ||
                nodeType === 'Index Only Scan' ||
                nodeType === 'Bitmap Heap Scan' ||
                nodeType === 'CTE Scan'
            ) {
                const rows = typeof node['Actual Rows'] === 'number'
                    ? node['Actual Rows']
                    : (node['Plan Rows'] || 0);
                leafScans.push({ nodeType, rows });
            }

            if (Array.isArray(node.Plans)) {
                for (const child of node.Plans) {
                    walk(child);
                }
            }
        }

        walk(planRoot);

        let scan_type = planRoot['Node Type'] || 'Unknown';
        if (leafScans.some(s => s.nodeType === 'Seq Scan')) {
            scan_type = 'Full Table Scan';
        } else if (leafScans.some(s => s.nodeType === 'Index Only Scan')) {
            scan_type = 'Index Only Scan';
        } else if (leafScans.some(s => s.nodeType === 'Index Scan')) {
            scan_type = 'Index Scan';
        } else if (leafScans.some(s => s.nodeType === 'Bitmap Heap Scan')) {
            scan_type = 'Bitmap Index Scan';
        } else if (scan_type === 'Seq Scan') {
            scan_type = 'Full Table Scan';
        }

        const scannedRows = leafScans.length > 0
            ? leafScans.reduce((sum, s) => sum + (s.rows || 0), 0)
            : (planRoot['Actual Rows'] ?? planRoot['Plan Rows'] ?? 0);

        return {
            scan_type,
            rows_scanned: scannedRows,
            index_used: indexes.length > 0 ? indexes[0] : null,
            has_sort: hasSort,
            join_type: joinType
        };
    }
}

module.exports = PostgresAnalyzer;
