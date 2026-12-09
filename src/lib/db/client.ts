import Database from "better-sqlite3";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import * as schema from "./schema";

export function dataDir(): string {
  return path.resolve(process.cwd(), process.env.DATA_DIR || "data");
}
export function mediaDir(): string {
  const d = path.join(dataDir(), "media");
  fs.mkdirSync(d, { recursive: true });
  return d;
}

const DDL = `
CREATE TABLE IF NOT EXISTS briefs (id TEXT PRIMARY KEY, name TEXT NOT NULL, product TEXT NOT NULL, audience TEXT NOT NULL,
  tone TEXT NOT NULL DEFAULT '', duration_sec INTEGER NOT NULL DEFAULT 12, aspect_ratio TEXT NOT NULL DEFAULT '16:9',
  brand_notes TEXT NOT NULL DEFAULT '', direction TEXT NOT NULL DEFAULT '{}', assets TEXT NOT NULL DEFAULT '{}', end_card TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS prompt_versions (id TEXT PRIMARY KEY, stage_id TEXT NOT NULL, version INTEGER NOT NULL,
  content TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS pv_stage ON prompt_versions(stage_id, version);
CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL, status TEXT NOT NULL,
  brief_id TEXT NOT NULL, brief_snapshot TEXT NOT NULL, style_snapshot TEXT NOT NULL, config TEXT NOT NULL, estimate TEXT,
  spend_usd REAL NOT NULL DEFAULT 0, is_demo INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, finished_at INTEGER);
CREATE TABLE IF NOT EXISTS pipelines (id TEXT PRIMARY KEY, run_id TEXT NOT NULL, label TEXT NOT NULL, spec TEXT NOT NULL,
  node_map TEXT NOT NULL, position INTEGER NOT NULL DEFAULT 0, mode TEXT NOT NULL DEFAULT 'creative');
CREATE INDEX IF NOT EXISTS pl_run ON pipelines(run_id);
CREATE TABLE IF NOT EXISTS stage_nodes (id TEXT PRIMARY KEY, run_id TEXT NOT NULL, stage TEXT NOT NULL, vendor TEXT NOT NULL,
  model TEXT NOT NULL, key TEXT NOT NULL, mode TEXT NOT NULL DEFAULT 'creative', input_hash TEXT, prompt_version INTEGER NOT NULL, style_version INTEGER NOT NULL,
  deps TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL DEFAULT 'pending', reused_from_node_id TEXT, prompts TEXT, output TEXT,
  error TEXT, latency_ms INTEGER, ttft_ms INTEGER, tokens_in INTEGER, tokens_out INTEGER, cost_usd REAL NOT NULL DEFAULT 0,
  retries INTEGER NOT NULL DEFAULT 0, schema_valid INTEGER, is_mock INTEGER NOT NULL DEFAULT 0, started_at INTEGER, finished_at INTEGER);
CREATE INDEX IF NOT EXISTS sn_run ON stage_nodes(run_id);
CREATE INDEX IF NOT EXISTS sn_key ON stage_nodes(key);
CREATE TABLE IF NOT EXISTS artifacts (id TEXT PRIMARY KEY, node_id TEXT NOT NULL, kind TEXT NOT NULL, shot_id TEXT,
  path TEXT NOT NULL, mime TEXT NOT NULL, meta TEXT, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS art_node ON artifacts(node_id);
CREATE TABLE IF NOT EXISTS votes (id TEXT PRIMARY KEY, kind TEXT NOT NULL, scope TEXT NOT NULL, stage TEXT, run_id TEXT,
  entity_a TEXT NOT NULL, entity_b TEXT, pipeline_a TEXT, pipeline_b TEXT, result TEXT, stars INTEGER, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS api_calls (id TEXT PRIMARY KEY, run_id TEXT, node_id TEXT, vendor TEXT NOT NULL, model TEXT NOT NULL,
  op TEXT NOT NULL, request TEXT, response TEXT, tokens_in INTEGER, tokens_out INTEGER, cost_usd REAL NOT NULL DEFAULT 0,
  latency_ms INTEGER, error TEXT, mock INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS ac_node ON api_calls(node_id);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS director_runs (id TEXT PRIMARY KEY, name TEXT NOT NULL, status TEXT NOT NULL, phase TEXT NOT NULL DEFAULT 'script',
  brief_id TEXT NOT NULL, brief_snapshot TEXT NOT NULL, config TEXT NOT NULL, estimate TEXT, final_path TEXT,
  spend_usd REAL NOT NULL DEFAULT 0, error TEXT, created_at INTEGER NOT NULL, finished_at INTEGER);
CREATE TABLE IF NOT EXISTS director_steps (id TEXT PRIMARY KEY, run_id TEXT NOT NULL, key TEXT NOT NULL, step TEXT NOT NULL, item TEXT,
  attempt INTEGER NOT NULL DEFAULT 1, vendor TEXT, model TEXT, status TEXT NOT NULL, prompt TEXT, output TEXT, error TEXT,
  cost_usd REAL NOT NULL DEFAULT 0, latency_ms INTEGER, is_mock INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, finished_at INTEGER);
CREATE INDEX IF NOT EXISTS ds_run ON director_steps(run_id);
CREATE TABLE IF NOT EXISTS director_notes (id TEXT PRIMARY KEY, run_id TEXT NOT NULL, shot_id TEXT NOT NULL, time_sec REAL, text TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open', reroll_key TEXT, detail TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS dn_run ON director_notes(run_id);
CREATE TABLE IF NOT EXISTS editor_projects (id TEXT PRIMARY KEY, run_id TEXT NOT NULL, doc TEXT NOT NULL, bin TEXT NOT NULL DEFAULT '[]',
  renders TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
`;

/** Columns added after a database was first created: added in place to existing databases. */
const COLUMN_MIGRATIONS: [table: string, column: string, ddl: string][] = [
  ["briefs", "direction", "ALTER TABLE briefs ADD COLUMN direction TEXT NOT NULL DEFAULT '{}'"],
  ["briefs", "assets", "ALTER TABLE briefs ADD COLUMN assets TEXT NOT NULL DEFAULT '{}'"],
  ["briefs", "end_card", "ALTER TABLE briefs ADD COLUMN end_card TEXT NOT NULL DEFAULT '{}'"],
  ["pipelines", "mode", "ALTER TABLE pipelines ADD COLUMN mode TEXT NOT NULL DEFAULT 'creative'"],
  ["stage_nodes", "mode", "ALTER TABLE stage_nodes ADD COLUMN mode TEXT NOT NULL DEFAULT 'creative'"],
  ["director_notes", "detail", "ALTER TABLE director_notes ADD COLUMN detail TEXT NOT NULL DEFAULT '{}'"],
];

function migrate(sqlite: Database.Database) {
  for (const [table, column, ddl] of COLUMN_MIGRATIONS) {
    const cols = sqlite.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
    if (!cols.some((c) => c.name === column)) sqlite.exec(ddl);
  }
}

export type DB = BetterSQLite3Database<typeof schema>;

export function openDb(file: string): { db: DB; sqlite: Database.Database } {
  if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
  const sqlite = new Database(file);
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("busy_timeout = 5000");
  sqlite.exec(DDL);
  migrate(sqlite);
  return { db: drizzle(sqlite, { schema }), sqlite };
}

const g = globalThis as unknown as { __adpipeDb?: { db: DB; sqlite: Database.Database; file: string } };

export function getDb(): DB {
  const file = path.join(dataDir(), "app.db");
  if (!g.__adpipeDb || g.__adpipeDb.file !== file) {
    g.__adpipeDb = { ...openDb(file), file };
  }
  return g.__adpipeDb.db;
}

export { schema };
