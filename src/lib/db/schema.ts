import { sqliteTable, text, integer, real, index } from "drizzle-orm/sqlite-core";

export const briefs = sqliteTable("briefs", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  product: text("product").notNull(),
  audience: text("audience").notNull(),
  tone: text("tone").notNull().default(""),
  durationSec: integer("duration_sec").notNull().default(12),
  aspectRatio: text("aspect_ratio").notNull().default("16:9"),
  brandNotes: text("brand_notes").notNull().default(""),
  direction: text("direction").notNull().default("{}"), // JSON CreativeDirection
  assets: text("assets").notNull().default("{}"), // JSON BriefAssets (uploaded images)
  endCard: text("end_card").notNull().default("{}"), // JSON EndCardSettings
  createdAt: integer("created_at").notNull(),
});

/** stageId is a stage id, or "_global" for the global style settings (content = JSON). */
export const promptVersions = sqliteTable(
  "prompt_versions",
  {
    id: text("id").primaryKey(),
    stageId: text("stage_id").notNull(),
    version: integer("version").notNull(),
    content: text("content").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("pv_stage").on(t.stageId, t.version)],
);

export const runs = sqliteTable("runs", {
  id: text("id").primaryKey(),
  kind: text("kind").notNull(), // "stage" | "pipeline"
  name: text("name").notNull(),
  status: text("status").notNull(), // planned|running|completed|cancelled|aborted_budget|failed
  briefId: text("brief_id").notNull(),
  briefSnapshot: text("brief_snapshot").notNull(), // JSON
  styleSnapshot: text("style_snapshot").notNull(), // JSON
  config: text("config").notNull(), // JSON: stage, budget cap, etc.
  estimate: text("estimate"), // JSON
  spendUsd: real("spend_usd").notNull().default(0),
  isDemo: integer("is_demo").notNull().default(0),
  createdAt: integer("created_at").notNull(),
  finishedAt: integer("finished_at"),
});

export const pipelines = sqliteTable(
  "pipelines",
  {
    id: text("id").primaryKey(),
    runId: text("run_id").notNull(),
    label: text("label").notNull(),
    spec: text("spec").notNull(), // JSON stage -> vendor
    nodeMap: text("node_map").notNull(), // JSON stage -> node id
    position: integer("position").notNull().default(0),
    mode: text("mode").notNull().default("creative"), // creative | directed
  },
  (t) => [index("pl_run").on(t.runId)],
);

export const stageNodes = sqliteTable(
  "stage_nodes",
  {
    id: text("id").primaryKey(),
    runId: text("run_id").notNull(),
    stage: text("stage").notNull(),
    vendor: text("vendor").notNull(),
    model: text("model").notNull(),
    key: text("key").notNull(), // structural dedupe key
    mode: text("mode").notNull().default("creative"), // effective mode of this node
    inputHash: text("input_hash"),
    promptVersion: integer("prompt_version").notNull(),
    styleVersion: integer("style_version").notNull(),
    deps: text("deps").notNull().default("[]"), // JSON array of node ids
    status: text("status").notNull().default("pending"),
    reusedFromNodeId: text("reused_from_node_id"),
    prompts: text("prompts"), // JSON CompiledPrompt[]
    output: text("output"), // JSON
    error: text("error"),
    latencyMs: integer("latency_ms"),
    ttftMs: integer("ttft_ms"),
    tokensIn: integer("tokens_in"),
    tokensOut: integer("tokens_out"),
    costUsd: real("cost_usd").notNull().default(0),
    retries: integer("retries").notNull().default(0),
    schemaValid: integer("schema_valid"),
    isMock: integer("is_mock").notNull().default(0),
    startedAt: integer("started_at"),
    finishedAt: integer("finished_at"),
  },
  (t) => [index("sn_run").on(t.runId), index("sn_key").on(t.key)],
);

export const artifacts = sqliteTable(
  "artifacts",
  {
    id: text("id").primaryKey(),
    nodeId: text("node_id").notNull(),
    kind: text("kind").notNull(), // image | video | video_final
    shotId: text("shot_id"),
    path: text("path").notNull(), // relative to data/media
    mime: text("mime").notNull(),
    meta: text("meta"), // JSON
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("art_node").on(t.nodeId)],
);

export const votes = sqliteTable("votes", {
  id: text("id").primaryKey(),
  kind: text("kind").notNull(), // "ab" | "stars"
  scope: text("scope").notNull(), // "stage" | "pipeline"
  stage: text("stage"), // stage id for stage scope
  runId: text("run_id"),
  // entity keys: for stage scope the vendor, for pipeline scope the vendor-per-stage signature
  entityA: text("entity_a").notNull(),
  entityB: text("entity_b"),
  pipelineA: text("pipeline_a"),
  pipelineB: text("pipeline_b"),
  result: text("result"), // a | b | tie | both_bad | skip
  stars: integer("stars"),
  createdAt: integer("created_at").notNull(),
});

export const apiCalls = sqliteTable(
  "api_calls",
  {
    id: text("id").primaryKey(),
    runId: text("run_id"),
    nodeId: text("node_id"),
    vendor: text("vendor").notNull(),
    model: text("model").notNull(),
    op: text("op").notNull(),
    request: text("request"),
    response: text("response"),
    tokensIn: integer("tokens_in"),
    tokensOut: integer("tokens_out"),
    costUsd: real("cost_usd").notNull().default(0),
    latencyMs: integer("latency_ms"),
    error: text("error"),
    mock: integer("mock").notNull().default(0),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("ac_node").on(t.nodeId)],
);

export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

// ------------------------------------------------------------------ Director pipeline (v2)

/** One Director run: one brief through script -> references -> checks -> keyframes -> video -> stitch -> human review. */
export const directorRuns = sqliteTable("director_runs", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  status: text("status").notNull(), // running|completed|failed|cancelled|aborted_budget
  phase: text("phase").notNull().default("script"), // the step currently running (or the last one)
  briefId: text("brief_id").notNull(),
  briefSnapshot: text("brief_snapshot").notNull(), // JSON Brief
  config: text("config").notNull(), // JSON DirectorConfig
  estimate: text("estimate"), // JSON DirectorEstimate
  finalPath: text("final_path"), // stitched ad in data/media
  spendUsd: real("spend_usd").notNull().default(0),
  error: text("error"),
  createdAt: integer("created_at").notNull(),
  finishedAt: integer("finished_at"),
});

/**
 * Every model call or ffmpeg job of a Director run, one row each. `key` is unique per run and makes
 * steps resumable: a finished key is never redone (e.g. "keyframe:s2:1" = shot s2, attempt 1).
 */
export const directorSteps = sqliteTable(
  "director_steps",
  {
    id: text("id").primaryKey(),
    runId: text("run_id").notNull(),
    key: text("key").notNull(),
    step: text("step").notNull(), // script|reference|sheet|check|pick|breakdown|keyframe|video|stitch
    item: text("item"), // character/location/prop/product id or shot id
    attempt: integer("attempt").notNull().default(1),
    vendor: text("vendor"),
    model: text("model"),
    status: text("status").notNull(), // running|success|failed|refused|cancelled
    prompt: text("prompt"),
    output: text("output"), // JSON
    error: text("error"),
    costUsd: real("cost_usd").notNull().default(0),
    latencyMs: integer("latency_ms"),
    isMock: integer("is_mock").notNull().default(0),
    createdAt: integer("created_at").notNull(),
    finishedAt: integer("finished_at"),
  },
  (t) => [index("ds_run").on(t.runId)],
);

/** Step 9: a human's note on a shot of the finished ad, and the re-roll it led to. */
export const directorNotes = sqliteTable(
  "director_notes",
  {
    id: text("id").primaryKey(),
    runId: text("run_id").notNull(),
    shotId: text("shot_id").notNull(),
    timeSec: real("time_sec"),
    text: text("text").notNull(),
    status: text("status").notNull().default("open"), // open|rerolling|rerolled|failed
    rerollKey: text("reroll_key"),
    /** JSON NoteDetail (director/types.ts): the moment in the scene's clip, the marked box, the marked frame, a reference image */
    detail: text("detail").notNull().default("{}"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("dn_run").on(t.runId)],
);

/** The video editor's project for one Director run (id = the run's id): its document, uploads and renders. */
export const editorProjects = sqliteTable("editor_projects", {
  id: text("id").primaryKey(),
  runId: text("run_id").notNull(),
  /** JSON EditDoc (lib/editor/timeline.ts) */
  doc: text("doc").notNull(),
  /** JSON [{ path, kind: "video" | "audio", name }]: files uploaded into this project */
  bin: text("bin").notNull().default("[]"),
  /** JSON [{ version, path, seconds, createdAt }] */
  renders: text("renders").notNull().default("[]"),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});
