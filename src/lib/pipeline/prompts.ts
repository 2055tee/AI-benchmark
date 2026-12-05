import { and, desc, eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { getDb } from "@/lib/db/client";
import { promptVersions, runs } from "@/lib/db/schema";
import { STAGE_LIST, STAGES, GLOBAL_STAGE, DEFAULT_STYLE, LEGACY_DEFAULTS } from "./stages";
import type { StyleSettings } from "./types";
import type { StageId } from "@/config/capabilities";

export class RunInProgressError extends Error {
  constructor() {
    super("A run is in progress. Prompt edits are blocked until it finishes or is cancelled.");
    this.name = "RunInProgressError";
  }
}

export function ensurePromptDefaults() {
  const db = getDb();
  const have = new Set(db.select({ s: promptVersions.stageId }).from(promptVersions).all().map((r) => r.s));
  const now = Date.now();
  for (const def of STAGE_LIST) {
    if (!have.has(def.id))
      db.insert(promptVersions).values({ id: randomUUID(), stageId: def.id, version: 1, content: def.defaultTemplate, createdAt: now }).run();
  }
  if (!have.has(GLOBAL_STAGE))
    db.insert(promptVersions).values({ id: randomUUID(), stageId: GLOBAL_STAGE, version: 1, content: JSON.stringify(DEFAULT_STYLE), createdAt: now }).run();
  upgradeLegacyDefaults();
}

/** A stage still on an old default template (never edited by the user) moves to the new default. */
function upgradeLegacyDefaults() {
  const db = getDb();
  for (const [stageId, olds] of Object.entries(LEGACY_DEFAULTS) as [StageId, string[]][]) {
    const cur = db.select().from(promptVersions).where(eq(promptVersions.stageId, stageId)).orderBy(desc(promptVersions.version)).limit(1).get();
    if (cur && olds.includes(cur.content))
      db.insert(promptVersions).values({ id: randomUUID(), stageId, version: cur.version + 1, content: STAGES[stageId].defaultTemplate, createdAt: Date.now() }).run();
  }
}

export function hasActiveRun(): boolean {
  return !!getDb().select({ id: runs.id }).from(runs).where(eq(runs.status, "running")).get();
}

export function getCurrentVersion(stageId: string): { version: number; content: string } {
  ensurePromptDefaults();
  const row = getDb().select().from(promptVersions).where(eq(promptVersions.stageId, stageId)).orderBy(desc(promptVersions.version)).limit(1).get();
  if (!row) throw new Error(`No prompt for ${stageId}`);
  return { version: row.version, content: row.content };
}

export function getVersionContent(stageId: string, version: number): string {
  const row = getDb().select().from(promptVersions).where(and(eq(promptVersions.stageId, stageId), eq(promptVersions.version, version))).get();
  if (!row) throw new Error(`Prompt ${stageId} v${version} not found`);
  return row.content;
}

export function listVersions(stageId: string) {
  ensurePromptDefaults();
  return getDb().select().from(promptVersions).where(eq(promptVersions.stageId, stageId)).orderBy(desc(promptVersions.version)).all();
}

export function getCurrentVersions(): { prompts: Record<string, number>; style: number } {
  ensurePromptDefaults();
  const prompts: Record<string, number> = {};
  for (const s of STAGE_LIST) prompts[s.id] = getCurrentVersion(s.id).version;
  return { prompts, style: getCurrentVersion(GLOBAL_STAGE).version };
}

export function getStyle(): { style: StyleSettings; version: number } {
  const cur = getCurrentVersion(GLOBAL_STAGE);
  return { style: { ...DEFAULT_STYLE, ...JSON.parse(cur.content) }, version: cur.version };
}

export function getStyleByVersion(version: number): StyleSettings {
  return { ...DEFAULT_STYLE, ...JSON.parse(getVersionContent(GLOBAL_STAGE, version)) };
}

/** Saves a new version only if the content actually changed. Blocked while a run is in progress. */
export function savePrompt(stageId: string, content: string): { version: number; changed: boolean } {
  if (stageId !== GLOBAL_STAGE && !(stageId in STAGES)) throw new Error(`Unknown stage ${stageId}`);
  if (hasActiveRun()) throw new RunInProgressError();
  const cur = getCurrentVersion(stageId);
  if (cur.content === content) return { version: cur.version, changed: false };
  const version = cur.version + 1;
  getDb().insert(promptVersions).values({ id: randomUUID(), stageId, version, content, createdAt: Date.now() }).run();
  return { version, changed: true };
}

export function resetPrompt(stageId: StageId) {
  return savePrompt(stageId, STAGES[stageId].defaultTemplate);
}
