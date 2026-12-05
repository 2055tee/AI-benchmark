import fs from "node:fs";
import { MIME_BY_EXT, mediaPath } from "@/lib/media";
import { STAGES } from "@/lib/pipeline/stages";
import type { getComparePipelines, promptChecks } from "@/lib/pipeline/compare";
import path from "node:path";

type Pls = ReturnType<typeof getComparePipelines>;

const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function dataUri(url: string, maxBytes = 6_000_000): string | null {
  try {
    const rel = url.replace(/^\/api\/media\//, "");
    const file = mediaPath(rel);
    const size = fs.statSync(file).size;
    if (size > maxBytes) return null;
    const mime = MIME_BY_EXT[path.extname(file).slice(1)] ?? "application/octet-stream";
    return `data:${mime};base64,${fs.readFileSync(file).toString("base64")}`;
  } catch {
    return null;
  }
}

function outputHtml(stage: string, s: any): string {
  const imgs = s.artifacts.filter((a: any) => a.kind === "image");
  const vids = s.artifacts.filter((a: any) => a.kind === "video_final").concat(s.artifacts.filter((a: any) => a.kind === "video"));
  let html = "";
  if (s.output && !s.output.items) html += `<pre>${esc(JSON.stringify(s.output, null, 2))}</pre>`;
  for (const a of imgs) {
    const u = dataUri(a.url);
    html += u ? `<figure><img src="${u}" alt="${esc(stage)} ${esc(a.shotId ?? "")}"><figcaption>${esc(a.shotId ?? "")}</figcaption></figure>` : `<p class="muted">image omitted (too large)</p>`;
  }
  const final = s.artifacts.find((a: any) => a.kind === "video_final");
  const toShow = final ? [final] : vids;
  for (const a of toShow) {
    const u = dataUri(a.url, 12_000_000);
    html += u ? `<video src="${u}" controls loop playsinline></video>` : `<p class="muted">video omitted (too large for a standalone file)</p>`;
  }
  if (s.node.status !== "success" && s.node.status !== "reused") html += `<p class="bad">${esc(s.node.status)}: ${esc(s.node.error ?? "")}</p>`;
  return html || `<p class="muted">no output</p>`;
}

export function buildHtmlReport(pls: Pls, checks: ReturnType<typeof promptChecks>, title: string): string {
  const stages = Object.keys(STAGES).filter((st) => pls.some((p) => p.stages[st]));
  const head = pls.map((p) => `<th>${esc(p.label)}<div class="muted">$${p.totals.costUsd.toFixed(3)} · ${(p.totals.latencyMs / 1000).toFixed(1)}s</div></th>`).join("");
  const rows = stages
    .map((st) => {
      const c = checks[st];
      const note = c ? `<div class="muted">prompt template identical for all: ${c.templateIdentical ? "yes" : "NO"}${c.promptIdentical ? " · full prompt identical" : " · filled-in upstream content differs (that is what is being compared)"}</div>` : "";
      return `<tr><th class="stage">${esc((STAGES as any)[st].index)}. ${esc((STAGES as any)[st].name)}${note}</th>${pls.map((p) => `<td>${p.stages[st] ? outputHtml(st, p.stages[st]) : '<span class="muted">N/A</span>'}</td>`).join("")}</tr>`;
    })
    .join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title><meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{background:#0a0b0f;color:#e8ebf3;font:14px/1.5 system-ui,sans-serif;margin:24px}h1{font-size:20px}table{border-collapse:collapse;width:100%}
th,td{border:1px solid #262a36;padding:10px;vertical-align:top;text-align:left;max-width:360px}th{background:#12141b}.stage{width:180px}.muted{color:#9aa3b5;font-weight:400;font-size:12px}
.bad{color:#ff7a7a}pre{white-space:pre-wrap;font-size:12px;margin:0}img,video{max-width:100%;border-radius:6px;display:block;margin:6px 0}figure{margin:0}</style></head>
<body><h1>${esc(title)}</h1><p class="muted">Exported ${new Date().toISOString()} · AdPipe Bench · human judging only</p><table><thead><tr><th></th>${head}</tr></thead><tbody>${rows}</tbody></table></body></html>`;
}
