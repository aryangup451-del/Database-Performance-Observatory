require('dotenv').config();
const mongoose = require('mongoose');
const redis = require('redis');

const QueryAnalysis = require('./models/QueryAnalysis');
const MySQLExecutor = require('./executors/mysqlExecutor');
const PostgresExecutor = require('./executors/postgresExecutor');
const SQLiteExecutor = require('./executors/sqliteExecutor');
const MariaDBExecutor = require('./executors/mariadbExecutor');
const MSSQLExecutor = require('./executors/mssqlExecutor');
const OracleExecutor = require('./executors/oracleExecutor');
const { createApp } = require('./app');
const { blockUnsafeQueries } = require('./utils/sqlGuard');

function startDefaultServer() {
    const redisClient = redis.createClient({ url: process.env.REDIS_URL || 'redis://localhost:6379' });
    redisClient.on('error', () => {});
    redisClient.connect().catch(console.error);

    const executors = {
        mysql: new MySQLExecutor({
            host: process.env.MYSQL_HOST || '127.0.0.1',
            port: process.env.MYSQL_PORT || 3307,
            user: process.env.MYSQL_USER || 'dpo_readonly',
            password: process.env.MYSQL_PASSWORD || 'readonly_password',
            database: process.env.MYSQL_DATABASE || 'dpo'
        }),
        postgresql: new PostgresExecutor({
            host: process.env.PG_HOST || '127.0.0.1',
            port: process.env.PG_PORT || 5432,
            user: process.env.PG_USER || 'dpo_readonly',
            password: process.env.PG_PASSWORD || 'readonly_password',
            database: process.env.PG_DATABASE || 'dpo'
        }),
        mariadb: new MariaDBExecutor({
            host: process.env.MARIADB_HOST || '127.0.0.1',
            port: process.env.MARIADB_PORT || 3308,
            user: process.env.MARIADB_USER || 'dpo_readonly',
            password: process.env.MARIADB_PASSWORD || 'readonly_password',
            database: process.env.MARIADB_DATABASE || 'dpo'
        }),
        mssql: new MSSQLExecutor({
            host: process.env.MSSQL_HOST || '127.0.0.1',
            port: process.env.MSSQL_PORT || 1433,
            user: process.env.MSSQL_USER || 'sa',
            password: process.env.MSSQL_PASSWORD || 'SuperStrongP@ssw0rd!',
            database: process.env.MSSQL_DATABASE || 'master'
        }),
        oracle: new OracleExecutor({
            host: process.env.ORACLE_HOST || '127.0.0.1',
            port: process.env.ORACLE_PORT || 1521,
            user: process.env.ORACLE_USER || 'system',
            password: process.env.ORACLE_PASSWORD || 'readonly_password',
            database: process.env.ORACLE_DATABASE || 'FREEPDB1'
        }),
        sqlite: new SQLiteExecutor('./sqlite.db')
    };

    mongoose.connect(process.env.MONGO_URI || 'mongodb://localhost:27017/dpo')
        .then(() => console.log('Connected to MongoDB'))
        .catch(err => console.error('MongoDB error:', err));

    const app = createApp({
        executors,
        redisClient,
        AnalysisModel: QueryAnalysis,
        isMongoConnected: () => mongoose.connection.readyState === 1
    });

    const PORT = process.env.PORT || 3001;
    return app.listen(PORT, () => {
        console.log(`DPO Backend running on port ${PORT}`);
    });
}

if (require.main === module) {
    startDefaultServer();
}

module.exports = {
    createApp,
    startDefaultServer,
    blockUnsafeQueries
};
