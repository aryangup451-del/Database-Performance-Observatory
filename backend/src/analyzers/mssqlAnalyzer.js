class MSSQLAnalyzer {
    static analyze(explainResult) {
        let scan_type = 'Unknown';
        let rows_scanned = 0;
        let index_used = null;
        let hasFullScan = false;

        if (Array.isArray(explainResult)) {
            for (const row of explainResult) {
                const op = row?.PhysicalOp || '';
                const stmt = row?.Argument || '';
                const est = parseFloat(row?.EstimateRows);

                if (op === 'Table Scan' || op === 'Clustered Index Scan') {
                    hasFullScan = true;
                    scan_type = 'Full Table Scan';
                    if (Number.isFinite(est)) rows_scanned += est;
                } else if (op === 'Index Scan') {
                    if (!hasFullScan) scan_type = 'Full Index Scan';
                    if (Number.isFinite(est)) rows_scanned += est;
                } else if (op.includes('Index Seek')) {
                    if (!hasFullScan) scan_type = 'Index Lookup';
                    if (Number.isFinite(est)) rows_scanned += est;
                }

                if (!index_used && stmt.includes('OBJECT:')) {
                    const objSection = stmt.match(/OBJECT:\(([^)]+)\)/);
                    const target = objSection ? objSection[1] : stmt;
                    const bracketNames = [...target.matchAll(/\[([^\]]+)\]/g)].map(m => m[1]);
                    if (bracketNames.length >= 3) {
                        index_used = bracketNames[bracketNames.length - 1];
                    }
                }
            }
        }

        return {
            scan_type,
            rows_scanned: Math.round(rows_scanned) || 0,
            index_used
        };
    }
}

module.exports = MSSQLAnalyzer;
