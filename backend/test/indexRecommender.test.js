const test = require('node:test');
const assert = require('node:assert/strict');

const IndexRecommender = require('../src/recommenders/indexRecommender');

test('IndexRecommender builds B-tree ESR (Equality, Sort, Range) composite indexes and resolves table aliases', () => {
    const sql = `
        SELECT o.id, o.total_amount
        FROM orders AS o
        WHERE o.total_amount > 250
          AND o.customer_id = 42
          AND o.status = 'PAID'
        ORDER BY o.created_at DESC
        LIMIT 25
    `;

    const recs = IndexRecommender.recommend(
        sql,
        { scan_type: 'Full Table Scan', rows_scanned: 15000 },
        { scan_type: 'Full Table Scan', rows_scanned: 15000 }
    );

    const mysqlRec = recs.find(r => r.database === 'mysql' && r.type === 'create_index');
    const pgRec = recs.find(r => r.database === 'postgresql' && r.type === 'create_index');

    assert.ok(mysqlRec);
    assert.ok(pgRec);
    assert.deepEqual(mysqlRec.columns, ['customer_id', 'status', 'created_at', 'total_amount']);
    assert.equal(
        mysqlRec.suggestion,
        'CREATE INDEX idx_orders_customer_id_status_created_at_total_amount ON orders(customer_id, status, created_at, total_amount);'
    );
});

test('IndexRecommender generates index advice across all 6 database engines including SQLite 0-row plans', () => {
    const sql = 'SELECT id FROM products p WHERE p.category_id = 7 AND p.price >= 50';
    const recs = IndexRecommender.recommend(sql, null, null, {
        mysql: { scan_type: 'Index Lookup', rows_scanned: 12 },
        postgresql: { scan_type: 'Index Scan', rows_scanned: 12 },
        sqlite: { scan_type: 'Full Table Scan', rows_scanned: 0 },
        oracle: { scan_type: 'Full Table Scan', rows_scanned: 12000 },
        mssql: { scan_type: 'Full Table Scan', rows_scanned: 8500 },
        mariadb: { scan_type: 'Full Table Scan', rows_scanned: 900 }
    });

    const engines = recs.filter(r => r.type === 'create_index').map(r => r.database).sort();
    assert.deepEqual(engines, ['mariadb', 'mssql', 'oracle', 'sqlite']);
    for (const r of recs.filter(x => x.type === 'create_index')) {
        assert.equal(r.suggestion, 'CREATE INDEX idx_products_category_id_price ON products(category_id, price);');
    }
});

test('IndexRecommender flags leading-wildcard LIKE, non-sargable functions, and SELECT * full scans', () => {
    const sql = `
        SELECT *
        FROM users u
        WHERE LOWER(u.email) = 'alice@example.com'
          AND u.bio LIKE '%distributed%'
    `;
    const recs = IndexRecommender.recommend(
        sql,
        { scan_type: 'Full Table Scan', rows_scanned: 5000 },
        { scan_type: 'Index Scan', rows_scanned: 1 }
    );

    const types = recs.map(r => r.type);
    assert.ok(types.includes('leading_wildcard'));
    assert.ok(types.includes('non_sargable_predicate'));
    assert.ok(types.includes('select_star_full_scan'));
});

test('Root package SDK entrypoint exports analyzers, IndexRecommender, sqlGuard, and comparisonEngine', () => {
    const sdk = require('../../index');
    assert.equal(typeof sdk.blockUnsafeQueries, 'function');
    assert.equal(typeof sdk.compareResults, 'function');
    assert.equal(typeof sdk.IndexRecommender.recommend, 'function');
    for (const engine of ['mysql', 'postgresql', 'sqlite', 'mariadb', 'mssql', 'oracle']) {
        assert.equal(typeof sdk.analyzers[engine].analyze, 'function');
    }
});
