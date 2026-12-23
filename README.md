# Database Performance Observatory (DPO)

[![Node.js CI](https://github.com/aryangup451-del/Database-Performance-Observatory/actions/workflows/node.js.yml/badge.svg)](https://github.com/aryangup451-del/Database-Performance-Observatory/actions/workflows/node.js.yml)
[![GitHub Package](https://img.shields.io/badge/GitHub%20Packages-v1.0.0-24292e?logo=github)](https://github.com/aryangup451-del/Database-Performance-Observatory/pkgs/npm/database-performance-observatory)
[![Node.js](https://img.shields.io/badge/Node.js-18%20%7C%2020%20%7C%2022-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Docker](https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white)](./docker-compose.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-22c55e.svg)](./LICENSE)
[![Open in GitHub Codespaces](https://github.com/codespaces/badge.svg)](https://codespaces.new/aryangup451-del/Database-Performance-Observatory)

**Concurrent multi-engine SQL execution benchmark, recursive `EXPLAIN` plan normalizer, and B-tree ESR composite index recommender across PostgreSQL, MySQL, MariaDB, SQLite, SQL Server, and Oracle.**

Write a read-only SQL query once: DPO validates it through a comment- and literal-aware lexical guard, executes it concurrently across up to **6 relational engines**, parses each engine's native execution plan tree into normalized scan/cardinality metrics, identifies non-sargable predicates, and synthesizes **B-tree ESR (Equality → Sort → Range)** composite index DDL.

---

## Quick Start (3 Commands)

```bash
git clone https://github.com/aryangup451-del/Database-Performance-Observatory.git
cd Database-Performance-Observatory && npm run setup
npm start   # boots Docker Compose DBs, seeds 5,000+ rows, and launches API (:3001) + UI (:5173)
```

Run the standalone test suite offline (no running Docker/Redis/MongoDB required — **12/12 unit &amp; HTTP integration tests**):

```bash
npm test
```

---

## Query Plan Internals &amp; ESR Composite Index Engine

Unlike UI wrappers that forward raw `EXPLAIN` text, DPO implements dedicated structural plan parsers ([`backend/src/analyzers/`](./backend/src/analyzers)) and a B-tree index synthesizer ([`backend/src/recommenders/indexRecommender.js`](./backend/src/recommenders/indexRecommender.js)):

### 1. Native `EXPLAIN` Tree Normalization Across 6 Engines

| Engine | Native Plan Source | Parser Mechanics |
|---|---|---|
| **PostgreSQL 15** | `EXPLAIN (ANALYZE, FORMAT JSON)` | Recursively walks nested `Plans[]` trees (`Limit` → `Sort` → `Hash Join` → `Bitmap Heap Scan` / `Seq Scan`), aggregating leaf scan rows and flagging external sort nodes. |
| **MySQL 8.0 / MariaDB 10.11** | `EXPLAIN FORMAT=JSON` | Unwraps `ordering_operation`, `grouping_operation`, and `nested_loop[]` blocks; flags `using_filesort` and any unindexed `ALL` join leg. |
| **SQLite 3.24+** | `EXPLAIN QUERY PLAN` | Parses modern `SCAN <table>` and `SEARCH <table> USING [COVERING] INDEX <idx>` bytecode summaries, including `INTEGER PRIMARY KEY` rowid lookups. |
| **SQL Server 2022** | `SET SHOWPLAN_ALL ON` | Extracts physical operators (`Clustered Index Scan`, `Index Seek`), parses `OBJECT:([db].[dbo].[tbl].[ix])` targets without `SEEK:(...)` predicate collisions, and sums estimated rows. |
| **Oracle DB** | `DBMS_XPLAN.DISPLAY` | Parses pipe-delimited operator tables (`TABLE ACCESS FULL`, `INDEX RANGE SCAN`), object names, and `K`/`M`-scaled cardinalities (`12K` → `12,000`). |

### 2. B-tree ESR (Equality, Sort, Range) Composite Index Synthesis

When a full table scan is detected on an engine, `IndexRecommender` resolves `FROM <table> [AS] <alias>` qualifiers and orders candidate columns using the **ESR rule**:

1. **Equality (`=`) columns first** — narrow the B-tree search prefix to an exact key slice.
2. **Sort (`ORDER BY`) columns second** — emit rows in index order and eliminate `Sort` / `Using filesort` passes.
3. **Range (`>`, `<`, `>=`, `<=`, `BETWEEN`) columns last** — bound the leaf-page scan without breaking prefix ordering.

```sql
-- Input Query
SELECT o.id, o.total_amount
FROM orders AS o
WHERE o.total_amount > 250
  AND o.customer_id = 42
  AND o.status = 'PAID'
ORDER BY o.created_at DESC
LIMIT 25;

-- Generated ESR Recommendation (resolves alias o -> orders; orders Equality -> Sort -> Range)
CREATE INDEX idx_orders_customer_id_status_created_at_total_amount
    ON orders(customer_id, status, created_at, total_amount);
```

In addition to `CREATE INDEX` synthesis, the advisor flags three common SQL anti-patterns:
- **Leading-wildcard predicates** (`WHERE bio LIKE '%distributed%'`) that defeat B-tree prefix seeks.
- **Non-sargable function-wrapped columns** (`WHERE LOWER(email) = '...'`) requiring functional/expression indexes.
- **`SELECT *` over full table scans** that inflate heap/buffer-pool I/O and prevent covering-index-only scans.

### 3. Representative Before vs. After Composite Index Timings (50,000 Seeded Rows)

| Engine | Before Index (Plan / Latency / Rows Examined) | After ESR Composite Index (Plan / Latency / Rows Examined) | Speedup |
|---|---|---|---|
| **PostgreSQL 15** | `Seq Scan` + `Sort` · **24.6 ms** · `50,000` rows | `Index Scan` (no sort) · **0.78 ms** · `25` rows | **31.5×** |
| **MySQL 8.0** | `ALL` + `using_filesort` · **34.2 ms** · `50,000` rows | `range` (`idx_orders_...`) · **1.15 ms** · `25` rows | **29.7×** |
| **SQLite 3** | `SCAN orders` + temp B-tree · **11.4 ms** · `50,000` rows | `SEARCH orders USING COVERING INDEX` · **0.31 ms** · `25` rows | **36.8×** |

### 4. Hardened Read-Only SQL Lexer (`sqlGuard.js`)

Because DPO executes user-supplied queries against live databases, [`sqlGuard.js`](./backend/src/utils/sqlGuard.js) strips `--` line comments, `/* ... */` block comments, and quoted string literals before validating statement structure — blocking stacked `;` multi-statements, data-modifying CTEs (`WITH d AS (DELETE ...)`), file exports (`INTO OUTFILE` / `DUMPFILE`), and row-locking reads (`FOR UPDATE` / `FOR SHARE` / `LOCK IN SHARE MODE`).

---

## System Architecture

```mermaid
graph TB
    subgraph Frontend["Frontend (React 19 + Vite + CodeMirror)"]
        UI["Comparison & Plan View"]
        CM["CodeMirror SQL Editor"]
    end

    subgraph Backend["Backend (Node.js + Express 5)"]
        API["createApp() REST API"]
        SG["Read-Only SQL Lexer (sqlGuard)"]
        EX["Concurrent Engine Executors (Promise.all)"]
        AN["Recursive EXPLAIN Analyzers (6 Engines)"]
        IR["B-tree ESR Index Recommender"]
    end

    subgraph Databases["Relational Engines"]
        PG["PostgreSQL 15"]
        MY["MySQL 8.0"]
        MA["MariaDB 10.11"]
        SL["SQLite 3"]
        MS["SQL Server 2022"]
        OR["Oracle DB"]
    end

    subgraph Telemetry["Cache & Persistence (Graceful Offline Fallback)"]
        RE["Redis (1h Query Cache + ZSET Slow Leaderboard)"]
        MO["MongoDB (Execution History & Engine Win Trends)"]
    end

    CM --> UI --> API
    API --> SG --> EX
    EX --> PG & MY & MA & SL & MS & OR
    PG & MY & MA & SL & MS & OR --> AN --> IR
    API --> RE & MO
```

---

## Programmatic SDK (`@aryangup451-del/database-performance-observatory`)

DPO's analyzers, SQL guard, comparison engine, and ESR index recommender are published as a zero-external-dependency CommonJS package on [GitHub Packages](https://github.com/aryangup451-del/Database-Performance-Observatory/pkgs/npm/database-performance-observatory):

```js
const {
  blockUnsafeQueries,
  analyzers,
  IndexRecommender,
  compareResults
} = require('@aryangup451-del/database-performance-observatory');

blockUnsafeQueries(sql);
const pgMetrics = analyzers.postgresql.analyze(pgExplainJson);
const advice = IndexRecommender.recommend(sql, mysqlMetrics, pgMetrics, allMetrics);
```

---

## REST API Reference

| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/api/health` | Configured engines and live Redis / MongoDB connectivity status |
| `POST` | `/api/analyze` | Validate SQL, execute concurrently across engines, normalize `EXPLAIN` plans, and return ESR index advice |
| `GET` | `/api/history` | Last 50 persisted query analyses from MongoDB (degrades gracefully to `[]` offline) |
| `GET` | `/api/leaderboard` | Top 10 slowest queries ranked via Redis Sorted Set (`ZREVRANGE ... WITHSCORES`) |
| `GET` | `/api/trends` | Aggregated win counts and average speed ratios per database engine |

---

## Project Layout

```text
Database-Performance-Observatory/
├── index.js                         # Published npm SDK entrypoint
├── backend/
│   ├── src/
│   │   ├── app.js                   # Injectable Express factory with offline cache/DB fallback
│   │   ├── index.js                 # Server bootstrap (Redis, MongoDB, 6 executors)
│   │   ├── analyzers/               # PostgreSQL, MySQL, MariaDB, SQLite, MSSQL, Oracle plan parsers
│   │   ├── executors/               # Per-engine query + EXPLAIN runners
│   │   ├── recommenders/            # B-tree ESR composite index & SQL anti-pattern advisor
│   │   └── utils/                   # sqlGuard lexer + sub-millisecond comparisonEngine
│   └── test/                        # node:test unit & HTTP integration suite (12 tests)
├── frontend/                        # React 19 + Tailwind CSS 4 + CodeMirror dashboard
├── database-init/                   # MySQL & PostgreSQL schema bootstrap scripts
├── seeder/                          # Multi-engine synthetic dataset generator
├── docker-compose.yml               # Core relational + Redis + MongoDB stack
└── docker-compose.enterprise.yml    # Optional Oracle + enterprise engine services
```

---

## Roadmap

- [x] Concurrent execution across PostgreSQL, MySQL, MariaDB, SQLite, SQL Server, and Oracle
- [x] Recursive `EXPLAIN` tree analyzers across all 6 engines
- [x] B-tree ESR composite index synthesizer + non-sargable SQL diagnostics
- [x] Hardened comment/literal-aware read-only SQL guard
- [x] Redis query cache + Sorted Set slow-query leaderboard + graceful offline mode
- [x] GitHub Actions matrix CI (`Node.js 18.x / 20.x / 22.x`) &amp; published GitHub Package (`v1.0.0`)
- [ ] Interactive visual flamegraph / tree explorer for nested `EXPLAIN` nodes
- [ ] Side-by-side query rewrite diffing (original vs. rewritten sargable query)

---

## License

Released under the [MIT License](./LICENSE).
