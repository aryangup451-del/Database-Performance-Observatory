const express = require('express');
const cors = require('cors');
const crypto = require('crypto');

const MySQLAnalyzer = require('./analyzers/mysqlAnalyzer');
const PostgresAnalyzer = require('./analyzers/postgresAnalyzer');
const SQLiteAnalyzer = require('./analyzers/sqliteAnalyzer');
const MariaDBAnalyzer = require('./analyzers/mariadbAnalyzer');
const MSSQLAnalyzer = require('./analyzers/mssqlAnalyzer');
const OracleAnalyzer = require('./analyzers/oracleAnalyzer');
const IndexRecommender = require('./recommenders/indexRecommender');
const { blockUnsafeQueries } = require('./utils/sqlGuard');
const { compareResults } = require('./utils/comparisonEngine');

const DEFAULT_ANALYZERS = {
    mysql: MySQLAnalyzer,
    postgresql: PostgresAnalyzer,
    sqlite: SQLiteAnalyzer,
    mariadb: MariaDBAnalyzer,
    mssql: MSSQLAnalyzer,
    oracle: OracleAnalyzer
};

function isRedisReady(redisClient) {
    return Boolean(redisClient && (redisClient.isOpen === undefined || redisClient.isOpen));
}

function isStoreReady(AnalysisModel, isMongoConnected) {
    if (!AnalysisModel) return false;
    if (typeof isMongoConnected === 'function') return Boolean(isMongoConnected());
    return true;
}

function createApp(deps = {}) {
    const executors = deps.executors || {};
    const analyzers = { ...DEFAULT_ANALYZERS, ...(deps.analyzers || {}) };
    const recommender = deps.recommender || IndexRecommender;
    const redisClient = deps.redisClient || null;
    const AnalysisModel = deps.AnalysisModel || null;
    const isMongoConnected = deps.isMongoConnected;

    const app = express();
    app.use(cors());
    app.use(express.json());

    app.get('/api/health', (req, res) => {
        res.json({
            status: 'ok',
            engines: Object.keys(executors),
            redis_connected: isRedisReady(redisClient),
            mongo_connected: isStoreReady(AnalysisModel, isMongoConnected)
        });
    });

    app.post('/api/analyze', async (req, res) => {
        const { query } = req.body || {};
        if (!query || typeof query !== 'string') {
            return res.status(400).json({ error: 'Valid query string required.' });
        }

        try {
            blockUnsafeQueries(query);

            const query_hash = crypto
                .createHash('md5')
                .update(query.trim().toLowerCase())
                .digest('hex');

            if (isRedisReady(redisClient)) {
                try {
                    const cached = await redisClient.get(`analysis:${query_hash}`);
                    if (cached) {
                        return res.json(JSON.parse(cached));
                    }
                } catch (_) {
                    // Proceed uncached when Redis is unavailable.
                }
            }

            const engineKeys = ['mysql', 'postgresql', 'sqlite', 'mariadb', 'mssql', 'oracle'];
            const execResults = await Promise.all(
                engineKeys.map(async (engine) => {
                    const exec = executors[engine];
                    if (!exec || typeof exec.executeQuery !== 'function') {
                        return [engine, { database: engine, error: `${engine} executor not configured` }];
                    }
                    try {
                        const out = await exec.executeQuery(query);
                        return [engine, out || { database: engine, error: 'Empty executor response' }];
                    } catch (err) {
                        return [engine, { database: engine, error: err.message }];
                    }
                })
            );

            const rawByEngine = Object.fromEntries(execResults);
            const normByEngine = {};
            const mergedResults = {};

            for (const engine of engineKeys) {
                const raw = rawByEngine[engine];
                const analyzer = analyzers[engine];
                const norm = (!raw.error && analyzer) ? (analyzer.analyze(raw.explain_plan) || {}) : {};
                normByEngine[engine] = norm;
                mergedResults[engine] = { ...raw, ...norm };
            }

            const recommendations = recommender.recommend(
                query,
                normByEngine.mysql,
                normByEngine.postgresql,
                normByEngine
            );

            const comparison = compareResults(mergedResults);

            const analysisDoc = {
                query_text: query,
                query_hash,
                results: mergedResults,
                comparison,
                recommendations
            };

            let responsePayload = analysisDoc;
            if (isStoreReady(AnalysisModel, isMongoConnected)) {
                try {
                    responsePayload = await AnalysisModel.create(analysisDoc);
                } catch (_) {
                    responsePayload = { ...analysisDoc, persisted: false };
                }
            }

            if (isRedisReady(redisClient)) {
                try {
                    await redisClient.setEx(`analysis:${query_hash}`, 3600, JSON.stringify(responsePayload));
                    for (const engine of engineKeys) {
                        const r = mergedResults[engine];
                        if (!r.error && typeof r.execution_time_ms === 'number' && r.execution_time_ms > 0) {
                            await redisClient.zAdd('leaderboard:slow_queries', [
                                { score: r.execution_time_ms, value: query }
                            ]);
                        }
                    }
                } catch (_) {
                    // Ignore cache write errors in degraded mode.
                }
            }

            return res.json(responsePayload);
        } catch (err) {
            return res.status(400).json({ error: err.message });
        }
    });

    app.get('/api/history', async (req, res) => {
        if (!isStoreReady(AnalysisModel, isMongoConnected)) {
            return res.json([]);
        }
        try {
            const history = await AnalysisModel.find()
                .sort({ submitted_at: -1 })
                .limit(50);
            return res.json(history);
        } catch (err) {
            return res.status(500).json({ error: err.message });
        }
    });

    app.get('/api/leaderboard', async (req, res) => {
        if (!isRedisReady(redisClient)) {
            return res.json([]);
        }
        try {
            const slowest = await redisClient.zRangeWithScores('leaderboard:slow_queries', 0, 9, { REV: true });
            return res.json(slowest);
        } catch (err) {
            return res.status(500).json({ error: err.message });
        }
    });

    app.get('/api/trends', async (req, res) => {
        if (!isStoreReady(AnalysisModel, isMongoConnected)) {
            return res.json([]);
        }
        try {
            const trends = await AnalysisModel.aggregate([
                { $match: { 'comparison.faster_db': { $exists: true, $ne: null } } },
                {
                    $group: {
                        _id: '$comparison.faster_db',
                        count: { $sum: 1 },
                        avg_speed_ratio: { $avg: '$comparison.speed_ratio' }
                    }
                },
                { $sort: { count: -1 } }
            ]);
            return res.json(trends);
        } catch (err) {
            return res.status(500).json({ error: err.message });
        }
    });

    return app;
}

module.exports = { createApp };
