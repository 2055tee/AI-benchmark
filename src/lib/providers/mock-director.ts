import { rngFrom } from "./mock";

/** The director's margin for slow video models (script.ts ACTION_MARGIN): an honest mock times its actions to fit it. */
const MARGIN = 1.2;
const honest = (screenSec: number) => Math.floor((screenSec / MARGIN) * 10) / 10;

/**
 * Mock answers for the Director pipeline's structured calls (schema names start with "director_").
 * The runner passes what the answer must line up with in `meta.director`.
 */
export interface DirectorMockContext {
  /** script */
  product?: string;
  /** the client's storyboard text (split into beats by the mock the way the director would) */
  storyboard?: string;
  durationSec?: number;
  range?: { min: number; max: number };
  uploads?: { characters: number; locations: number };
  /** check / pick */
  items?: string[];
  attempt?: number;
  /** breakdown */
  shotIds?: string[];
  /** sheet */
  name?: string;
  /** scene rewrite (step 9): the scene's shots as they are now, and how many open notes it has */
  scene?: { shots: { id: string; steps: { sec: number; what: string }[]; characterIds: string[] }[]; notes: number };
  /** Fix scene, one issue: the step number and the reviewer's own version of it ("" = new options) */
  step?: number;
  mine?: string;
  /** edit: the script's planned cut */
  editIn?: number;
  screenSec?: number;
}

const CUTS = ["cut_on_action", "insert", "match_cut", "whip_pan", "dissolve"] as const;

/** The whole script as Claude writes it (string lists), before it is split into the plan and the shots. */
export function directorMockScript(ctx: DirectorMockContext): any {
  return directorMockObject("director_script_full", ctx, "");
}

export function directorMockObject(schemaName: string, ctx: DirectorMockContext, prompt: string): unknown {
  // the director is asked twice (plan, then shots); both answers come from the same script so they agree
  if (schemaName === "director_plan" || schemaName === "director_script") {
    const { shots, ...plan } = directorMockScript(ctx);
    return schemaName === "director_plan" ? plan : { shots };
  }
  const rng = rngFrom(`${schemaName}|${prompt}`);
  switch (schemaName) {
    case "director_script_full": {
      const range = ctx.range ?? { min: 4, max: 8 };
      const total = ctx.durationSec ?? 12;
      // quick cuts: about 2 s on screen per shot, each cut from a clip of the shortest length
      const n = Math.max(2, Math.min(8, Math.round(total / 2)));
      const per = range.min;
      const screen = Math.round((total / n) * 10) / 10;
      const prod = (ctx.product ?? "the product").split(/\s+/).slice(0, 4).join(" ");
      // [[mockslow:script]] in the product: a story whose actions need far more time than the ad has (the run stops)
      const timed = (screenSec: number) => (/\[\[mockslow:script\]\]/.test(ctx.product ?? "") ? screenSec * 1.5 : honest(screenSec));
      const nChars = Math.max(1, ctx.uploads?.characters ?? 1);
      const nLocs = Math.max(1, ctx.uploads?.locations ?? 1);
      const beats = ["hook", "build", "payoff", "close"] as const;
      // the client's storyboard split into beats (one per sentence or line), spread over the shots so every beat is covered
      const sb = (ctx.storyboard ?? "").split(/(?<=[.!?])\s+|\n+/).map((x) => x.trim()).filter(Boolean);
      const storyboardBeats = sb.map((text, j) => ({ id: `b${j + 1}`, text }));
      const beatsOf = (i: number) => storyboardBeats.filter((_, j) => Math.min(n - 1, Math.floor((j * n) / storyboardBeats.length)) === i).map((b) => b.id);
      return {
        title: `${prod}: Morning Ritual`,
        logline: `One morning, ${prod} turns a rushed start into a calm one.`,
        tagline: "Start it right",
        grade: "warm",
        story: { hook: "A blaring alarm, a hand slaps it off.", build: "She drags herself to the kitchen.", payoff: `${prod} wakes her up with a smile.`, close: `${prod} hero shot on the counter.` },
        storyboardBeats: storyboardBeats.map((b) => `${b.id} | ${b.text}`),
        product: { name: prod, description: `${prod}, a matte green bottle with a gold cap and a cream label.`, packaging: "matte green glass bottle with a gold screw cap and a cream paper label", keyFeatures: ["matte green bottle", "gold cap", "cream label with dark serif logo"] },
        characters: Array.from({ length: nChars }, (_, i) => ({
          id: `c${i + 1}`,
          name: ["Maya", "Leo", "Priya"][i] ?? `Person ${i + 1}`,
          role: i === 0 ? "main" : "supporting",
          appearance: "late 20s, warm brown skin, short curly black hair, slim build",
          wardrobe: "oversized cream knit sweater, grey joggers",
          keyFeatures: ["short curly black hair", "warm brown skin", "cream knit sweater", "small gold hoop earrings"],
        })),
        locations: Array.from({ length: nLocs }, (_, i) => ({ id: `l${i + 1}`, name: ["sunlit apartment kitchen", "small city balcony"][i] ?? `location ${i + 1}`, description: "white tiles, oak counter, plants on the windowsill", timeOfDay: "early morning, low warm sun", layout: "door on the left wall; a long oak counter along the back wall under the window; the fridge on the right; clear floor in front of the counter", lighting: "low warm sun through the back window, soft bounce from the white tiles", spots: ["counter | the long oak counter | medium view across the counter toward the window, the fridge at the right edge", "fridge | the fridge | medium view of the fridge from the counter, the door on the left"] })),
        props: [{ id: "p1", name: "ceramic mug", description: "matte white ceramic mug", hero: rng.next() > 0.5 }],
        avoid: ["a bottle held by the neck"],
        shots: Array.from({ length: n }, (_, i) => ({
          id: `s${i + 1}`,
          beat: beats[Math.min(beats.length - 1, Math.floor((i * beats.length) / n))],
          durationSec: per,
          screenSec: i === n - 1 ? Math.min(per, screen + 1) : screen,
          editIn: i === n - 1 ? 0 : Math.min(1, per - screen),
          actionSec: timed(i === n - 1 ? Math.min(per, screen + 1) : screen),
          locationId: `l${(i % nLocs) + 1}`,
          spotId: "counter",
          characterIds: i === n - 1 ? [] : ["c1"],
          propIds: i === 1 ? ["p1"] : [],
          productVisible: i >= n - 2,
          action: ["Maya reaches out and silences the alarm, then sits up.", "Maya pours from the bottle into the mug and takes a sip.", "Maya smiles as the sun hits her face.", "The bottle stands on the counter as light sweeps across it."][i % 4],
          blocking: "Maya stands at the oak counter facing the window, the bottle on the counter at her right hand; camera at the fridge looking across her left shoulder",
          camera: { angle: ["high angle", "eye level", "low angle", "eye level"][i % 4], lens: ["63° FOV", "47° FOV", "29° FOV", "12° FOV"][i % 4], framing: ["medium shot", "medium close-up", "close-up", "tight product close-up"][i % 4], movement: ["static", "slow push-in", "pan right", "slow orbit left"][i % 4] },
          lighting: "low warm morning sun from window left, soft bounce fill",
          sound: ["alarm buzzing, sheets rustling", "liquid pouring, ceramic clink", "birds outside, soft exhale", "quiet room tone"][i % 4],
          startState: `Frame ${i + 1} starts: Maya in the cream sweater, bottle in her right hand.`,
          endState: `Frame ${i + 1} ends: Maya lowers the mug, looking out of the window.`,
          cutToNext: i === n - 1 ? "none" : CUTS[i % CUTS.length],
          cutNote: i === n - 1 ? "" : "the hand movement carries across the cut",
          storyboardBeatIds: beatsOf(i),
          foley: i === 1 ? ["1.2 | liquid pours into the ceramic mug, then a soft clink"] : [],
          // the action timed in steps that add up to actionSec (two halves when there is room for two)
          actionSteps: ((a: number) => (a >= 2 ? [`${a / 2} | she reaches out`, `${a / 2} | she settles back`] : [`${a} | she reaches out`]))(timed(i === n - 1 ? Math.min(per, screen + 1) : screen)),
        })),
      };
    }
    case "director_sheet":
      return {
        sheet: `${ctx.name ?? "The character"} is a woman in her late twenties with warm brown skin, an oval face, dark brown almond eyes, full brows and short tight black curls cut close at the sides. Slim build, medium height. She wears an oversized cream cable-knit sweater, grey cotton joggers and small gold hoop earrings.`,
        keyFeatures: ["late twenties", "warm brown skin", "short tight black curls", "oversized cream cable-knit sweater", "small gold hoop earrings"],
      };
    case "director_check": {
      const items = ctx.items ?? ["looks right"];
      // the first attempt fails about one time in four (or always with [[mockfail:check]]), so the regenerate path runs in mock mode
      const forced = /\[\[mockfail:check\]\]/.test(prompt);
      const fail = (ctx.attempt ?? 1) === 1 && (forced || rng.next() < 0.25);
      const bad = fail ? rng.int(0, items.length - 1) : -1;
      return {
        items: items.map((item, i) => ({ item, ok: i !== bad, note: i === bad ? "does not match the plan" : "matches" })),
        fix: fail ? `Fix: ${items[bad]}` : "",
      };
    }
    case "director_edit":
      return { segments: [{ editIn: ctx.editIn ?? 0.5, screenSec: (ctx.screenSec ?? 2) * 1.2 }], reason: "starts on the motion and ends after the action lands" };
    case "director_pick":
      return { better: rng.next() < 0.5 ? "A" : "B", reason: "Gets more checklist items right." };
    case "director_scenereview": {
      // note 1 against step 1 of the first shot (one option); step 2 too hard for the model (three options)
      const sh = ctx.scene?.shots[0];
      if (!sh) return { issues: [], lookNotes: [], summary: "Nothing to change." };
      const issues = [];
      if (ctx.scene?.notes) issues.push({ shot: sh.id, step: 1, kind: "contradiction", note: 1, why: "The note wants another person to do this step.", options: [[`${sh.steps[0].sec} | ${sh.steps[0].what.replace(/[.s]+$/, "")}, as the note asks`]] });
      if (sh.steps.length > 1)
        issues.push({
          shot: sh.id,
          step: 2,
          kind: "hard",
          note: 0,
          why: "Two objects in one hand: the model merges them.",
          options: [["1.5 | She carries one bottle in each hand"], ["1 | She sets one bottle down", "1 | She picks up the other"], ["1.5 | The moment happens off screen"]],
        });
      return { issues, lookNotes: ctx.scene?.notes && ctx.scene.notes > 1 ? [2] : [], summary: "One note clashes with the script; one step is too hard for the video model." };
    }
    case "director_beatoptions": {
      const mine = (ctx.mine ?? "").trim();
      if (mine && !/pinch|back of/i.test(mine)) return { hard: false, why: "", options: [[`1.5 | ${mine}`]] };
      const n = rng.int(1, 9999);
      return {
        hard: !!mine,
        why: mine ? "A precise hand action while holding something: the model fumbles it." : "",
        options: [[`1.5 | She bumps the door shut with her hip (${n})`], [`1.5 | The door swings shut as she turns (${n})`], [`1.5 | She walks out of frame; the door closes off screen (${n})`]],
      };
    }
    default:
      throw new Error(`No director mock for ${schemaName}`);
  }
}
