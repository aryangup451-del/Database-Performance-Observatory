class SQLiteAnalyzer {
    static analyze(explainResult) {
        if (!Array.isArray(explainResult) || explainResult.length === 0) {
            return { scan_type: 'Unknown', rows_scanned: 0, index_used: null };
        }

        let hasFullScan = false;
        let scan_type = 'Unknown';
        let index_used = null;
        const indexes = [];

        for (const step of explainResult) {
            const rawDetail = typeof step?.detail === 'string' ? step.detail.trim() : '';
            if (!rawDetail) continue;
            const upper = rawDetail.toUpperCase();

            const pkMatch = upper.includes('USING INTEGER PRIMARY KEY');
            const idxMatch = rawDetail.match(/\bUSING\s+(COVERING\s+)?INDEX\s+([^\s(]+)/i);
            const isSearch = /^SEARCH\b/i.test(rawDetail);
            const isScan = /^SCAN\b/i.test(rawDetail) && !/^SCAN\s+SUBQUERY\b/i.test(rawDetail);

            if (pkMatch) {
                if (!hasFullScan) scan_type = 'Primary Key Lookup';
                indexes.push('PRIMARY');
            } else if (idxMatch) {
                const isCovering = Boolean(idxMatch[1]);
                const idxName = idxMatch[2];
                indexes.push(idxName);
                if (!hasFullScan) {
                    scan_type = isCovering ? 'Covering Index Lookup' : (isScan ? 'Full Index Scan' : 'Index Lookup');
                }
            } else if (isScan) {
                hasFullScan = true;
                scan_type = 'Full Table Scan';
            } else if (isSearch && !hasFullScan && scan_type === 'Unknown') {
                scan_type = 'Index Lookup';
            }
        }

        if (indexes.length > 0) {
            index_used = indexes[0];
        }

        return {
            scan_type,
            rows_scanned: 0,
            index_used
        };
    }
}

module.exports = SQLiteAnalyzer;
