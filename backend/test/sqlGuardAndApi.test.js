const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const { blockUnsafeQueries } = require('../src/utils/sqlGuard');
const { compareResults } = require('../src/utils/comparisonEngine');
const { createApp } = require('../src/app');

test('sqlGuard accepts valid read-only SELECT, EXPLAIN, CTE, comments, and literals with semicolons', () => {
    assert.equal(blockUnsafeQueries('SELECT id, total_amount FROM orders WHERE status = \'PAID\';'), true);
    assert.equal(blockUnsafeQueries('-- leading comment\nSELECT * FROM products WHERE note = \'a; DROP TABLE x\''), true);
    assert.equal(blockUnsafeQueries('/* multi\nline */ WITH recent AS (SELECT id FROM orders) SELECT * FROM recent'), true);
    assert.equal(blockUnsafeQueries('EXPLAIN SELECT * FROM users'), true);
});

test('sqlGuard rejects multi-statements, write CTEs, file exports, and locking reads', () => {
    assert.throws(() => blockUnsafeQueries(''), /Valid query string required/);
    assert.throws(() => blockUnsafeQueries('UPDATE orders SET total_amount = 0'), /Only SELECT/);
    assert.throws(() => blockUnsafeQueries('SELECT 1; DROP TABLE orders'), /Multi-statement/);
    assert.throws(() => blockUnsafeQueries('SELECT 1; SELECT 2'), /Multi-statement/);
    assert.throws(() => blockUnsafeQueries('WITH d AS (DELETE FROM orders RETURNING id) SELECT * FROM d'), /Disallowed SQL keyword/);
    assert.throws(() => blockUnsafeQueries('SELECT * INTO OUTFILE \'/tmp/dump\' FROM orders'), /File export/);
    assert.throws(() => blockUnsafeQueries('SELECT * FROM orders FOR UPDATE'), /Row-locking/);
    assert.throws(() => blockUnsafeQueries('/* unclosed comment SELECT 1'), /unclosed block comment/);
});

test('compareResults preserves 0ms sub-millisecond runs and returns null when all engines fail', () => {
    const subMs = compareResults({
        mysql: { execution_time_ms: 1.5, error: null },
        sqlite: { execution_time_ms: 0, error: null },
        postgresql: { error: 'connection refused' }
    });
    assert.equal(subMs.faster_db, 'sqlite');
    assert.equal(subMs.slowest_db, 'mysql');
    assert.equal(subMs.engine_count, 2);
    assert.ok(Number.isFinite(subMs.speed_ratio));

    const allFailed = compareResults({
        mysql: { error: 'ECONNREFUSED' },
        postgresql: { error: 'ECONNREFUSED' }
    });
    assert.equal(allFailed.faster_db, null);
    assert.equal(allFailed.engine_count, 0);
    assert.equal(allFailed.speed_ratio, 1);

    const zeroTie = compareResults({
        sqlite: { execution_time_ms: 0, error: null },
        postgresql: { execution_time_ms: 0, error: null }
    });
    assert.equal(zeroTie.speed_ratio, 1);
});

test('Express /api/analyze works offline without Redis/Mongo and serves cached responses when Redis is online', async () => {
    let mysqlCalls = 0;
    const memRedis = new Map();
    const fakeRedis = {
        isOpen: true,
        async get(k) { return memRedis.get(k) || null; },
        async setEx(k, _ttl, v) { memRedis.set(k, v); },
        async zAdd() {}
    };

    const app = createApp({
        redisClient: fakeRedis,
        AnalysisModel: null,
        executors: {
            mysql: {
                async executeQuery() {
                    mysqlCalls++;
                    return {
                        database: 'mysql',
                        execution_time_ms: 4.2,
                        rows_returned: 10,
                        explain_plan: { query_block: { table: { access_type: 'ALL', rows: 500 } } },
                        error: null
                    };
                }
            },
            sqlite: {
                async executeQuery() {
                    return {
                        database: 'sqlite',
                        execution_time_ms: 0,
                        rows_returned: 10,
                        explain_plan: [{ detail: 'SCAN TABLE orders' }],
                        error: null
                    };
                }
            }
        }
    });

    const server = http.createServer(app);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const base = `http://127.0.0.1:${port}`;

    try {
        const healthRes = await fetch(`${base}/api/health`);
        assert.equal(healthRes.status, 200);
        const health = await healthRes.json();
        assert.equal(health.status, 'ok');
        assert.equal(health.redis_connected, true);

        const badRes = await fetch(`${base}/api/analyze`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ query: 'SELECT 1; DROP TABLE users;' })
        });
        assert.equal(badRes.status, 400);

        const okRes = await fetch(`${base}/api/analyze`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ query: '-- comment\nSELECT * FROM orders WHERE total_amount > 100' })
        });
        assert.equal(okRes.status, 200);
        const payload = await okRes.json();
        assert.equal(payload.comparison.faster_db, 'sqlite');
        assert.equal(mysqlCalls, 1);

        // Second request hits Redis cache without invoking executors again
        const cachedRes = await fetch(`${base}/api/analyze`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ query: '-- comment\nSELECT * FROM orders WHERE total_amount > 100' })
        });
        assert.equal(cachedRes.status, 200);
        assert.equal(mysqlCalls, 1);
    } finally {
        await new Promise(resolve => server.close(resolve));
    }
});
