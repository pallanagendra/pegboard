// Storage for usage counts and errors, in a Cloudflare D1 (SQLite) database bound to the Pages project
// as USAGE_DB. Used by functions/api/usage.js (writes) and functions/api/stats.js (reads).
//
// Counts are kept per day, never per visit: one row says "on this day, this tool was used N times".
// The tables are created on first use, so there is no migration step.
import { LIMITS, errorId } from '../src/assets/js/usage-core.js';

export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS usage_daily (
    day TEXT NOT NULL,
    env TEXT NOT NULL,
    tool TEXT NOT NULL,
    event TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '',
    count INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (day, env, tool, event, detail)
  ) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS audience_daily (
    day TEXT NOT NULL,
    env TEXT NOT NULL,
    tool TEXT NOT NULL,
    device TEXT NOT NULL,
    country TEXT NOT NULL,
    count INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (day, env, tool, device, country)
  ) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS errors (
    id TEXT PRIMARY KEY,
    env TEXT NOT NULL,
    tool TEXT NOT NULL,
    version TEXT NOT NULL,
    kind TEXT NOT NULL,
    message TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT '',
    stack TEXT NOT NULL DEFAULT '',
    browser TEXT NOT NULL DEFAULT '',
    os TEXT NOT NULL DEFAULT '',
    first_seen TEXT NOT NULL,
    last_seen TEXT NOT NULL,
    count INTEGER NOT NULL DEFAULT 1
  )`,
  'CREATE INDEX IF NOT EXISTS errors_by_last_seen ON errors (env, last_seen)',
  `CREATE TABLE IF NOT EXISTS error_budget (
    day TEXT PRIMARY KEY,
    n INTEGER NOT NULL DEFAULT 0
  )`,
];

const ready = new WeakMap();

/** Create the tables once per database connection (cheap: "IF NOT EXISTS"). */
export function ensureSchema(db) {
  if (!ready.has(db)) {
    const p = db.batch(SCHEMA.map((sql) => db.prepare(sql))).catch((err) => {
      ready.delete(db);
      throw err;
    });
    ready.set(db, p);
  }
  return ready.get(db);
}

// Add one to a day's counter. A new label is only stored while the tool has fewer than
// LIMITS.detailsPerTool labels that day; after that it is counted as "other".
const COUNT_EVENT = `
  INSERT INTO usage_daily (day, env, tool, event, detail, count)
  SELECT ?1, ?2, ?3, ?4,
    CASE
      WHEN ?5 = '' THEN ''
      WHEN EXISTS (SELECT 1 FROM usage_daily WHERE day = ?1 AND env = ?2 AND tool = ?3 AND event = ?4 AND detail = ?5) THEN ?5
      WHEN (SELECT COUNT(*) FROM usage_daily WHERE day = ?1 AND env = ?2 AND tool = ?3 AND event = ?4 AND detail <> '') < ?6 THEN ?5
      ELSE 'other'
    END,
    1
  WHERE true
  ON CONFLICT (day, env, tool, event, detail) DO UPDATE SET count = count + 1`;

const COUNT_AUDIENCE = `
  INSERT INTO audience_daily (day, env, tool, device, country, count) VALUES (?1, ?2, ?3, ?4, ?5, 1)
  ON CONFLICT (day, env, tool, device, country) DO UPDATE SET count = count + 1`;

/**
 * Store one checked report (from readReport).
 * where = { day: '2026-12-06', now: ISO time, device: 'mobile'|'desktop', country: 'US', browser, os }
 */
export async function recordReport(db, report, where) {
  await ensureSchema(db);
  const { env, tool, version } = report;
  const statements = [];
  for (const { event, detail } of report.events) {
    statements.push(db.prepare(COUNT_EVENT).bind(where.day, env, tool, event, detail, LIMITS.detailsPerTool));
    if (event === 'open') statements.push(db.prepare(COUNT_AUDIENCE).bind(where.day, env, tool, where.device, where.country));
  }
  if (statements.length) await db.batch(statements);

  for (const e of report.errors) {
    const id = await errorId([env, tool, version, e.kind, e.message, e.source, where.browser.replace(/ \d+$/, ''), where.os]);
    const seen = await db.prepare('UPDATE errors SET count = count + 1, last_seen = ?1, browser = ?2 WHERE id = ?3').bind(where.now, where.browser, id).run();
    if (seen.meta?.changes) continue;
    // a new kind of error: store it, up to LIMITS.newErrorsPerDay a day
    const room = await db
      .prepare('INSERT INTO error_budget (day, n) VALUES (?1, 1) ON CONFLICT (day) DO UPDATE SET n = n + 1 WHERE n < ?2 RETURNING n')
      .bind(where.day, LIMITS.newErrorsPerDay)
      .first();
    if (!room) continue;
    await db
      .prepare(
        `INSERT INTO errors (id, env, tool, version, kind, message, source, stack, browser, os, first_seen, last_seen, count)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?11, 1)
         ON CONFLICT (id) DO UPDATE SET count = count + 1, last_seen = ?11`,
      )
      .bind(id, env, tool, version, e.kind, e.message, e.source, e.stack, where.browser, where.os, where.now)
      .run();
  }
}

/** Everything the stats page shows, for one environment and a range of days (inclusive). */
export async function readStats(db, { env, from, to }) {
  await ensureSchema(db);
  const all = (sql, ...args) => db.prepare(sql).bind(...args).all().then((r) => r.results || []);
  const [events, daily, devices, countries, errors] = await Promise.all([
    all(
      `SELECT tool, event, detail, SUM(count) AS n FROM usage_daily
       WHERE day BETWEEN ?1 AND ?2 AND env = ?3 GROUP BY tool, event, detail`,
      from, to, env,
    ),
    all(
      `SELECT day, event, SUM(count) AS n FROM usage_daily
       WHERE day BETWEEN ?1 AND ?2 AND env = ?3 AND detail = '' GROUP BY day, event`,
      from, to, env,
    ),
    all(
      `SELECT device, SUM(count) AS n FROM audience_daily
       WHERE day BETWEEN ?1 AND ?2 AND env = ?3 GROUP BY device`,
      from, to, env,
    ),
    all(
      `SELECT country, SUM(count) AS n FROM audience_daily
       WHERE day BETWEEN ?1 AND ?2 AND env = ?3 GROUP BY country ORDER BY n DESC LIMIT 15`,
      from, to, env,
    ),
    all(
      `SELECT tool, version, kind, message, source, stack, browser, os, first_seen, last_seen, count FROM errors
       WHERE env = ?1 AND last_seen >= ?2 ORDER BY last_seen DESC LIMIT 100`,
      env, from,
    ),
  ]);

  const tools = {};
  for (const r of events) {
    const t = (tools[r.tool] ||= { tool: r.tool, open: 0, use: 0, download: 0, copy: 0, details: {} });
    if (r.detail === '') t[r.event] = r.n;
    else ((t.details[r.event] ||= {})[r.detail] = r.n);
  }
  const days = {};
  for (const r of daily) (days[r.day] ||= { day: r.day, open: 0, use: 0, download: 0, copy: 0 })[r.event] = r.n;

  return {
    env,
    from,
    to,
    tools: Object.values(tools),
    daily: Object.values(days).sort((a, b) => a.day.localeCompare(b.day)),
    devices: Object.fromEntries(devices.map((r) => [r.device, r.n])),
    countries: countries.map((r) => ({ country: r.country, n: r.n })),
    errors,
  };
}
