'use strict';

const MySQLAnalyzer = require('./backend/src/analyzers/mysqlAnalyzer');
const PostgresAnalyzer = require('./backend/src/analyzers/postgresAnalyzer');
const SQLiteAnalyzer = require('./backend/src/analyzers/sqliteAnalyzer');
const MariaDBAnalyzer = require('./backend/src/analyzers/mariadbAnalyzer');
const MSSQLAnalyzer = require('./backend/src/analyzers/mssqlAnalyzer');
const OracleAnalyzer = require('./backend/src/analyzers/oracleAnalyzer');
const IndexRecommender = require('./backend/src/recommenders/indexRecommender');
const { blockUnsafeQueries } = require('./backend/src/utils/sqlGuard');
const { compareResults } = require('./backend/src/utils/comparisonEngine');

module.exports = {
    analyzers: {
        mysql: MySQLAnalyzer,
        postgresql: PostgresAnalyzer,
        sqlite: SQLiteAnalyzer,
        mariadb: MariaDBAnalyzer,
        mssql: MSSQLAnalyzer,
        oracle: OracleAnalyzer
    },
    MySQLAnalyzer,
    PostgresAnalyzer,
    SQLiteAnalyzer,
    MariaDBAnalyzer,
    MSSQLAnalyzer,
    OracleAnalyzer,
    IndexRecommender,
    blockUnsafeQueries,
    compareResults
};
