function parseOracleRows(token) {
    if (!token) return 0;
    const m = String(token).trim().match(/^(\d+(?:\.\d+)?)([KMG])?$/i);
    if (!m) return 0;
    const base = parseFloat(m[1]);
    const mult = m[2] ? m[2].toUpperCase() : '';
    if (mult === 'K') return Math.round(base * 1_000);
    if (mult === 'M') return Math.round(base * 1_000_000);
    if (mult === 'G') return Math.round(base * 1_000_000_000);
    return Math.round(base);
}

class OracleAnalyzer {
    static analyze(explainResult) {
        let scan_type = 'Unknown';
        let rows_scanned = 0;
        let index_used = null;
        let hasFullScan = false;

        if (Array.isArray(explainResult)) {
            for (const row of explainResult) {
                const planLine = row?.PLAN_TABLE_OUTPUT || '';
                const upper = planLine.toUpperCase();

                // Parse pipe-delimited DBMS_XPLAN columns when available: | Id | Operation | Name | Rows | ...
                const cols = planLine.includes('|')
                    ? planLine.split('|').map(c => c.trim()).filter((_, idx, arr) => idx > 0 && idx < arr.length - 1)
                    : [];
                const nameCol = cols[2] || null;
                const rowsCol = cols[3] || null;

                if (upper.includes('TABLE ACCESS FULL')) {
                    hasFullScan = true;
                    scan_type = 'Full Table Scan';
                    rows_scanned += parseOracleRows(rowsCol);
                } else if (upper.includes('INDEX UNIQUE SCAN')) {
                    if (!hasFullScan) scan_type = 'Index Lookup';
                    if (!index_used && nameCol) index_used = nameCol;
                    rows_scanned += parseOracleRows(rowsCol);
                } else if (upper.includes('INDEX RANGE SCAN')) {
                    if (!hasFullScan) scan_type = 'Index Range Scan';
                    if (!index_used && nameCol) index_used = nameCol;
                    rows_scanned += parseOracleRows(rowsCol);
                } else if (upper.includes('INDEX FAST FULL SCAN') || upper.includes('INDEX FULL SCAN')) {
                    if (!hasFullScan) scan_type = 'Full Index Scan';
                    if (!index_used && nameCol) index_used = nameCol;
                    rows_scanned += parseOracleRows(rowsCol);
                }
            }
        }

        return {
            scan_type,
            rows_scanned,
            index_used
        };
    }
}

module.exports = OracleAnalyzer;
