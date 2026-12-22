const sqlite3 = require('sqlite3').verbose();
const { promisify } = require('util');
const { blockUnsafeQueries } = require('../utils/sqlGuard');

class SQLiteExecutor {
    constructor(dbPath = ':memory:') {
        this.db = new sqlite3.Database(dbPath);
        this.allAsync = promisify(this.db.all.bind(this.db));
    }

    async executeQuery(query) {
        try {
            blockUnsafeQueries(query);
        } catch (err) {
            return { database: 'sqlite', error: err.message };
        }

        try {
            const explainResult = await this.allAsync(`EXPLAIN QUERY PLAN ${query}`);

            const start = process.hrtime.bigint();
            const actualResult = await this.allAsync(query);
            const end = process.hrtime.bigint();
            const executionTimeMs = Number(end - start) / 1000000.0;

            return {
                database: 'sqlite',
                execution_time_ms: executionTimeMs,
                rows_returned: actualResult.length,
                explain_plan: explainResult,
                error: null
            };
        } catch (err) {
            return {
                database: 'sqlite',
                error: err.message
            };
        }
    }
}

module.exports = SQLiteExecutor;
