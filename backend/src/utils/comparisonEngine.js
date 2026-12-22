function isValidTiming(result) {
    return Boolean(
        result &&
        !result.error &&
        typeof result.execution_time_ms === 'number' &&
        Number.isFinite(result.execution_time_ms) &&
        result.execution_time_ms >= 0
    );
}

function compareResults(resultsByEngine) {
    const entries = Object.entries(resultsByEngine || {})
        .filter(([, res]) => isValidTiming(res))
        .map(([db, res]) => ({ db, time: res.execution_time_ms }))
        .sort((a, b) => a.time - b.time);

    if (entries.length === 0) {
        return {
            faster_db: null,
            slowest_db: null,
            speed_ratio: 1,
            max_speed_ratio: 1,
            engine_count: 0
        };
    }

    const fastest = entries[0];
    const slowest = entries[entries.length - 1];

    if (entries.length === 1) {
        return {
            faster_db: fastest.db,
            slowest_db: fastest.db,
            speed_ratio: 1,
            max_speed_ratio: 1,
            engine_count: 1
        };
    }

    const runnerUp = entries[1];
    const safeDenom = fastest.time > 0 ? fastest.time : 0.001;
    const rawRunnerRatio = fastest.time === 0 && runnerUp.time === 0 ? 1 : runnerUp.time / safeDenom;
    const rawMaxRatio = fastest.time === 0 && slowest.time === 0 ? 1 : slowest.time / safeDenom;

    return {
        faster_db: fastest.db,
        slowest_db: slowest.db,
        speed_ratio: Number(rawRunnerRatio.toFixed(2)),
        max_speed_ratio: Number(rawMaxRatio.toFixed(2)),
        engine_count: entries.length
    };
}

module.exports = {
    compareResults,
    isValidTiming
};
