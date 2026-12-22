const test = require('node:test');
const assert = require('node:assert/strict');

const SQLiteAnalyzer = require('../src/analyzers/sqliteAnalyzer');
const PostgresAnalyzer = require('../src/analyzers/postgresAnalyzer');
const MySQLAnalyzer = require('../src/analyzers/mysqlAnalyzer');
const MariaDBAnalyzer = require('../src/analyzers/mariadbAnalyzer');
const MSSQLAnalyzer = require('../src/analyzers/mssqlAnalyzer');
const OracleAnalyzer = require('../src/analyzers/oracleAnalyzer');

test('SQLiteAnalyzer parses SQLite 3.24+ SCAN/SEARCH, COVERING INDEX, and end-of-line index names', () => {
    const modernIdx = SQLiteAnalyzer.analyze([
        { id: 3, parent: 0, detail: 'SEARCH orders USING COVERING INDEX idx_orders_status' }
    ]);
    assert.equal(modernIdx.scan_type, 'Covering Index Lookup');
    assert.equal(modernIdx.index_used, 'idx_orders_status');

    const modernScan = SQLiteAnalyzer.analyze([
        { id: 2, parent: 0, detail: 'SCAN orders' }
    ]);
    assert.equal(modernScan.scan_type, 'Full Table Scan');
    assert.equal(modernScan.index_used, null);

    const joinWithScan = SQLiteAnalyzer.analyze([
        { id: 4, parent: 0, detail: 'SCAN orders' },
        { id: 8, parent: 0, detail: 'SEARCH users USING INTEGER PRIMARY KEY (rowid=?)' }
    ]);
    assert.equal(joinWithScan.scan_type, 'Full Table Scan');
    assert.equal(joinWithScan.index_used, 'PRIMARY');
});

test('PostgresAnalyzer walks nested Sort, Limit, Join, and Bitmap Heap Scan subtrees', () => {
    const sortOverSeq = PostgresAnalyzer.analyze({
        Plan: {
            'Node Type': 'Limit',
            'Plan Rows': 10,
            Plans: [{
                'Node Type': 'Sort',
                'Plan Rows': 25000,
                Plans: [{
                    'Node Type': 'Seq Scan',
                    'Relation Name': 'orders',
                    'Plan Rows': 25000,
                    'Actual Rows': 24800
                }]
            }]
        }
    });
    assert.equal(sortOverSeq.scan_type, 'Full Table Scan');
    assert.equal(sortOverSeq.rows_scanned, 24800);
    assert.equal(sortOverSeq.has_sort, true);

    const bitmapPlan = PostgresAnalyzer.analyze([{
        Plan: {
            'Node Type': 'Bitmap Heap Scan',
            'Actual Rows': 120,
            Plans: [{
                'Node Type': 'Bitmap Index Scan',
                'Index Name': 'idx_orders_customer_id',
                'Actual Rows': 120
            }]
        }
    }]);
    assert.equal(bitmapPlan.scan_type, 'Bitmap Index Scan');
    assert.equal(bitmapPlan.index_used, 'idx_orders_customer_id');
    assert.equal(bitmapPlan.rows_scanned, 120);
});

test('MySQLAnalyzer and MariaDBAnalyzer unwrap ordering_operation and flag unindexed nested_loop tables', () => {
    const filesortPlan = {
        query_block: {
            ordering_operation: {
                using_filesort: true,
                table: {
                    table_name: 'orders',
                    access_type: 'range',
                    key: 'idx_orders_created_at',
                    rows_examined_per_scan: 340
                }
            }
        }
    };
    const mysqlRes = MySQLAnalyzer.analyze(filesortPlan);
    assert.equal(mysqlRes.scan_type, 'Index Range Scan');
    assert.equal(mysqlRes.index_used, 'idx_orders_created_at');
    assert.equal(mysqlRes.rows_scanned, 340);
    assert.equal(mysqlRes.using_filesort, true);

    const mariaJoinScan = MariaDBAnalyzer.analyze({
        query_block: {
            nested_loop: [
                { table: { access_type: 'ALL', rows: 5000 } },
                { table: { access_type: 'eq_ref', key: 'PRIMARY', rows: 1 } }
            ]
        }
    });
    assert.equal(mariaJoinScan.scan_type, 'Full Table Scan');
    assert.equal(mariaJoinScan.rows_scanned, 5001);
});

test('MSSQLAnalyzer and OracleAnalyzer extract index names and K/M scaled row counts', () => {
    const mssqlRes = MSSQLAnalyzer.analyze([
        {
            PhysicalOp: 'Index Seek',
            Argument: 'OBJECT:([dpo].[dbo].[orders].[IX_orders_user_id]), SEEK:([dpo].[dbo].[orders].[user_id]=(42))',
            EstimateRows: '18.4'
        }
    ]);
    assert.equal(mssqlRes.scan_type, 'Index Lookup');
    assert.equal(mssqlRes.index_used, 'IX_orders_user_id');
    assert.equal(mssqlRes.rows_scanned, 18);

    const oracleRes = OracleAnalyzer.analyze([
        { PLAN_TABLE_OUTPUT: '|   0 | SELECT STATEMENT            |                    |    12K |' },
        { PLAN_TABLE_OUTPUT: '|*  1 |  INDEX RANGE SCAN           | IDX_ORDERS_STATUS  |    12K |' }
    ]);
    assert.equal(oracleRes.scan_type, 'Index Range Scan');
    assert.equal(oracleRes.index_used, 'IDX_ORDERS_STATUS');
    assert.equal(oracleRes.rows_scanned, 12000);
});
