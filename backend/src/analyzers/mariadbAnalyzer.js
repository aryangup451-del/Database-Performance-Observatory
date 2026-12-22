const { analyzeMySQLFamilyPlan } = require('./mysqlAnalyzer');

class MariaDBAnalyzer {
    static analyze(rawPlan) {
        return analyzeMySQLFamilyPlan(rawPlan);
    }
}

module.exports = MariaDBAnalyzer;
