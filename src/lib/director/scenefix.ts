import { parseStep } from "./script";
import type { BeatOptionsWire, SceneReviewWire } from "./schemas";
import type { FixChoice, FixIssue, FixStep, SceneFix } from "./types";

/**
 * Step 9, "Fix scene": the pure part. It cleans up the director's answer into issues the reviewer can choose from,
 * and lays the chosen options over a scene's steps. No model call, no database.
 */

type ShotSteps = { id: string; steps: FixStep[] };

/** "sec | what" strings -> steps (one or two; at most 3), each 1-10 s and at most 400 characters. */
export function toSteps(raw: string[]): FixStep[] {
  return raw
    .map(parseStep)
    .filter((x): x is NonNullable<typeof x> => !!x)
    .map((x) => ({ sec: Math.min(10, Math.max(1, Math.round(x.sec * 10) / 10)), what: x.what.replace(/\s+/g, " ").slice(0, 400) }))
    .slice(0, 3);
}

const same = (a: string, b: string) => a.replace(/\s+/g, " ").trim().toLowerCase() === b.replace(/\s+/g, " ").trim().toLowerCase();
const optionText = (o: FixStep[]) => o.map((s) => `${s.sec} | ${s.what}`).join(" / ");

/** The director's answer as issues: unknown shots and steps dropped, one issue per step, 1 or 3 options each. */
export function normalizeReview(w: SceneReviewWire, shots: ShotSteps[], noteIds: string[]): SceneFix {
  const issues: FixIssue[] = [];
  const taken = new Set<string>();
  for (const x of w.issues) {
    const sh = shots.find((s) => s.id === x.shot);
    const k = Math.round(x.step);
    if (!sh || k < 1 || k > sh.steps.length || taken.has(`${sh.id}:${k}`)) continue;
    const options = x.options
      .map(toSteps)
      .filter((o) => o.length)
      .slice(0, x.kind === "contradiction" ? 1 : 3);
    if (!options.length) continue;
    taken.add(`${sh.id}:${k}`);
    issues.push({
      id: `i${issues.length + 1}`,
      shotId: sh.id,
      step: k,
      beat: sh.steps[k - 1].what,
      kind: x.kind,
      noteId: x.note >= 1 && x.note <= noteIds.length ? noteIds[x.note - 1] : undefined,
      why: x.why.replace(/\s+/g, " ").slice(0, 400),
      options,
      seen: [],
      rounds: 1,
    });
  }
  const look = [...new Set(w.lookNotes)].filter((k) => k >= 1 && k <= noteIds.length).map((k) => noteIds[k - 1]);
  return { createdAt: Date.now(), summary: w.summary.replace(/\s+/g, " ").slice(0, 400), issues, lookNoteIds: look.filter((id) => !issues.some((i) => i.noteId === id)) };
}

/**
 * One issue after the options call. With the reviewer's own version: easy = it becomes the "mine" choice; hard =
 * three new options replace the old ones (a new round), and the verdict says why. Without: new options only.
 */
export function withOptions(issue: FixIssue, w: BeatOptionsWire, mine: string): FixIssue {
  const options = w.options
    .map(toSteps)
    .filter((o) => o.length)
    .filter((o) => !issue.seen.includes(optionText(o)) && !issue.options.some((p) => optionText(p) === optionText(o)));
  const text = mine.trim();
  if (text && !w.hard) {
    // the verdict: doable; the reviewer's words as steps (or as one step, if the answer had none)
    const steps = options[0] ?? [{ sec: Math.min(10, Math.max(1, issue.options[0]?.reduce((a, s) => a + s.sec, 0) || 1.5)), what: text.slice(0, 400) }];
    return { ...issue, mine: { text, hard: false, why: "", steps } };
  }
  const next = options.slice(0, 3);
  if (!next.length) throw new Error("The director gave no new options; try again or write your own");
  return {
    ...issue,
    seen: [...issue.seen, ...issue.options.map(optionText)].slice(-30),
    options: next,
    rounds: issue.rounds + 1,
    mine: text ? { text, hard: true, why: w.why.replace(/\s+/g, " ").slice(0, 400), steps: [{ sec: issue.options[0]?.reduce((a, s) => a + s.sec, 0) || 1.5, what: text.slice(0, 400) }] } : issue.mine,
  };
}

/**
 * The scene's steps with the reviewer's choices laid in: each chosen option replaces its one step. Issues with no
 * choice, or "keep", leave the step as it is. Refuses when a step changed since the issue was found.
 */
export function applyChoices(shots: ShotSteps[], fix: SceneFix, choices: FixChoice[]): { steps: Record<string, FixStep[]>; used: FixIssue[] } {
  const used: { issue: FixIssue; steps: FixStep[] }[] = [];
  for (const c of choices) {
    const issue = fix.issues.find((i) => i.id === c.issueId);
    if (!issue) throw new Error(`Unknown issue ${c.issueId}; run Fix scene again`);
    if (c.pick === "keep") continue;
    const steps = c.pick === "mine" ? issue.mine?.steps : issue.options[c.pick];
    if (!steps?.length) throw new Error(`No such choice for ${issue.shotId} step ${issue.step}`);
    used.push({ issue, steps });
  }
  const out: Record<string, FixStep[]> = {};
  for (const sh of shots) {
    const mine = used.filter((u) => u.issue.shotId === sh.id).sort((a, b) => b.issue.step - a.issue.step);
    if (!mine.length) continue;
    const steps = sh.steps.map((s) => ({ ...s }));
    for (const u of mine) {
      const cur = steps[u.issue.step - 1];
      if (!cur || !same(cur.what, u.issue.beat)) throw new Error(`${sh.id} step ${u.issue.step} has changed since Fix scene looked at it; run Fix scene again`);
      steps.splice(u.issue.step - 1, 1, ...u.steps);
    }
    out[sh.id] = steps.slice(0, 10);
  }
  return { steps: out, used: used.map((u) => u.issue) };
}
