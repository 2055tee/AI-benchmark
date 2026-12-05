import fs from "node:fs";
import path from "node:path";
import { sha } from "@/lib/pipeline/compiler";
import { castOf } from "@/lib/pipeline/cast";
import type { StageId } from "@/config/capabilities";
import type { MockMeta } from "./types";

/** Deterministic PRNG (mulberry32) seeded from a string. */
export function rngFrom(seed: string) {
  const h = sha(seed);
  let a = parseInt(h.slice(0, 8), 16) >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    pick<T>(arr: readonly T[]): T {
      return arr[Math.floor(next() * arr.length)];
    },
    int(min: number, max: number) {
      return Math.floor(next() * (max - min + 1)) + min;
    },
  };
}

type Rng = ReturnType<typeof rngFrom>;

const NAMES = ["Maya Okafor", "Leo Marchetti", "Priya Nair", "Jonas Weber", "Sofia Ramos", "Kenji Aoki", "Amara Diallo", "Theo Lindqvist"];
const LOOKS = [
  "mid-20s, athletic build, warm brown skin, short curly hair, expressive eyes",
  "early 30s, lean, light olive skin, dark tousled hair, easy half-smile",
  "late 20s, medium build, freckled, auburn shoulder-length hair, confident posture",
  "mid-30s, tall, deep brown skin, closely cropped hair, calm focused gaze",
];
const WARDROBE = ["charcoal technical jacket and soft grey tee", "cream knit sweater and dark denim", "minimal black athleisure with a single bright accent", "linen shirt, rolled sleeves, earth-tone apron"];
const PERSONALITY = ["quietly determined", "playful and curious", "calm, deliberate, warm", "driven but humble"];
const TOKENS = ["warm rim light on face", "signature accent colour on wardrobe", "same hairstyle in every frame", "relaxed confident posture", "small silver ring on left hand"];
const LOCATIONS = ["a sunlit loft studio with tall windows", "a rain-washed city street at blue hour", "a cozy corner kitchen with exposed brick", "a minimalist bathroom with marble surfaces", "a quiet rooftop overlooking the skyline"];
const PROPS = ["linen cloth", "ceramic mug", "scattered petals", "glass surfaces", "wooden bench", "city map", "steam wisps", "chalk dust"];
const TIMES = ["golden hour", "early morning", "blue hour", "soft overcast midday", "late evening"];
const PALETTES = [["amber", "deep teal", "cream"], ["neon lime", "graphite", "white"], ["blush", "gold", "ivory"], ["espresso", "burnt orange", "oat"]];
const MOODS = ["intimate and aspirational", "kinetic and bold", "serene and luxurious", "warm and nostalgic"];
const BEATS = ["Hook", "Problem", "Reveal", "Benefit", "Payoff", "Call to action"];
const ACTIONS = ["lifts the product toward camera and pauses", "walks through frame, glancing back with a smile", "slowly pours and watches the texture", "tightens laces / adjusts the product with a deliberate motion", "breathes out, relaxed, as the moment lands"];
const BLOCKING = ["enters from frame left, stops on the mark", "stays centred, hands in the lower third", "moves toward window light, camera follows", "turns from profile to three-quarter"];
const LIGHT_SETUPS = ["large soft key from camera left with gentle fill", "backlit with warm rim and bounce fill", "window light with negative fill on the right", "practical lamps plus low-key haze"];
const KEY_LIGHTS = ["45-degree softbox", "overhead diffused panel", "low sun through window", "narrow beauty dish"];
const TEMPS = ["3200K warm", "5600K neutral daylight", "4300K soft white", "2800K candle-warm"];
const ANGLES = ["eye level", "low angle hero", "high angle", "over-the-shoulder", "dutch tilt, slight"];
const LENSES = ["35mm", "50mm", "85mm portrait", "24mm wide", "100mm macro"];
const MOVES = ["slow push-in", "static locked-off", "smooth lateral dolly", "handheld subtle drift", "gentle crane up"];
const FRAMINGS = ["medium close-up", "wide establishing", "tight close-up on product", "medium shot, rule of thirds"];

function shortProduct(brief?: { product: string }) {
  const p = brief?.product ?? "the product";
  return p.split(/\s+/).slice(0, 3).join(" ");
}

function shotIds(meta: MockMeta, rng: Rng, count?: number): string[] {
  const fromScript = (meta.upstream?.script?.shots as { id: string }[] | undefined)?.map((s) => s.id);
  if (fromScript?.length) return fromScript;
  const n = count ?? 3;
  return Array.from({ length: n }, (_, i) => `s${i + 1}`);
}

export function mockStructuredObject(stage: StageId, vendor: string, meta: MockMeta, promptText: string): unknown {
  const seed = `${vendor}|${stage}|${meta.seedOverride ?? promptText}`;
  const rng = rngFrom(seed);
  const brief = meta.brief;
  const prod = shortProduct(brief);
  const total = brief?.durationSec ?? 12;
  switch (stage) {
    case "script": {
      const n = rng.int(3, 4);
      const per = Math.max(2, Math.round(total / n));
      return {
        title: `${prod}: ${rng.pick(["Made For Moments", "Feel The Difference", "The Quiet Upgrade", "Begin Again"])}`,
        logline: `A short ${brief?.tone ?? "inspiring"} film that shows ${brief?.audience ?? "people"} why ${prod} belongs in their day.`,
        tagline: rng.pick(["Made for your mornings", "Feel the difference", "Begin again, better"]),
        voiceover: `${rng.pick(["Some things just fit.", "Every day deserves a better start.", "It's the little details."])} ${prod}. ${rng.pick(["Made for you.", "Feel it.", "Make it yours."])}`,
        shots: Array.from({ length: n }, (_, i) => ({
          id: `s${i + 1}`,
          beat: BEATS[Math.min(i, BEATS.length - 1)],
          description: `${rng.pick(["Close on", "Wide view of", "Hero moment with", "Intimate detail of"])} ${prod} — ${rng.pick(["morning light spills in", "the character reaches out", "texture and detail fill the frame", "a confident smile lands"])}.`,
          durationSec: per,
        })),
      };
    }
    case "character": {
      // a main character, sometimes with one supporting character
      const n = rng.int(1, 2);
      const names = [...NAMES];
      return {
        characters: Array.from({ length: n }, (_, i) => {
          const name = names.splice(rng.int(0, names.length - 1), 1)[0];
          return {
            id: `c${i + 1}`,
            name,
            role: i === 0 ? "main" : "supporting",
            appearance: rng.pick(LOOKS),
            wardrobe: rng.pick(WARDROBE),
            personality: rng.pick(PERSONALITY),
            consistencyTokens: [rng.pick(TOKENS), rng.pick(TOKENS), "same face and hairstyle in every frame"].filter(
              (v, j, a) => a.indexOf(v) === j,
            ),
          };
        }),
      };
    }
    case "scene": {
      const ids = shotIds(meta, rng);
      const place = rng.pick(LOCATIONS);
      // usually one location; sometimes the last shots move to a second place
      const second = ids.length > 2 && rng.int(0, 1) === 1 ? rng.pick(LOCATIONS.filter((l) => l !== place)) : null;
      const split = second ? ids.length - 1 : ids.length;
      const locations = [{ id: "l1", name: place, description: `${place}, empty, everyday details`, shots: ids.slice(0, split) }];
      if (second) locations.push({ id: "l2", name: second, description: `${second}, empty, everyday details`, shots: ids.slice(split) });
      return {
        locations,
        location: place,
        props: [rng.pick(PROPS), rng.pick(PROPS), rng.pick(PROPS)].filter((v, i, a) => a.indexOf(v) === i),
        timeOfDay: rng.pick(TIMES),
        palette: rng.pick(PALETTES),
        mood: rng.pick(MOODS),
      };
    }
    case "actions":
    {
      const ids = castOf(meta.upstream?.character).map((c) => c.id);
      // the main character is in every shot; a supporting character joins some shots
      const cast = (i: number) => (ids.length > 1 && i % 2 === 1 ? ids.slice(0, 2) : ids.slice(0, 1));
      return { shots: shotIds(meta, rng).map((shotId, i) => ({ shotId, characters: cast(i), action: rng.pick(ACTIONS), blocking: rng.pick(BLOCKING) })) };
    }
    case "lighting":
      return {
        shots: shotIds(meta, rng).map((shotId) => ({
          shotId,
          setup: rng.pick(LIGHT_SETUPS),
          keyLight: rng.pick(KEY_LIGHTS),
          colorTemp: rng.pick(TEMPS),
          mood: rng.pick(MOODS),
        })),
      };
    case "camera":
      return {
        shots: shotIds(meta, rng).map((shotId) => ({
          shotId,
          angle: rng.pick(ANGLES),
          lens: rng.pick(LENSES),
          movement: rng.pick(MOVES),
          framing: rng.pick(FRAMINGS),
        })),
      };
    default:
      throw new Error(`No structured mock for stage ${stage}`);
  }
}

/** Mock structured output as JSON text (so the real validate/repair path is exercised). */
export function mockStructuredText(stage: StageId, vendor: string, meta: MockMeta, promptText: string): string {
  return JSON.stringify(mockStructuredObject(stage, vendor, meta, promptText), null, 2);
}

/** Directive markers in a brief let tests/demos force edge cases in mock mode only. */
export function mockDirective(
  prompt: string,
  kind: "fail" | "refuse" | "badjson",
  vendor: string,
  stage?: string,
): boolean {
  const re = new RegExp(`\\[\\[${kind}:([a-z*]+):([a-zA-Z*]+)\\]\\]`, "g");
  for (const m of prompt.matchAll(re)) {
    if ((m[1] === "*" || m[1] === vendor) && (m[2] === "*" || m[2] === stage)) return true;
  }
  return false;
}

export function aspectDims(aspect: string, base = 640): { w: number; h: number } {
  const [a, b] = aspect.split(":").map(Number);
  if (!a || !b) return { w: base, h: Math.round((base * 9) / 16) };
  return a >= b ? { w: base, h: Math.round((base * b) / a) } : { w: Math.round((base * a) / b), h: base };
}

/** Placeholder image (SVG). Colours depend only on the seed, never on the vendor, so blind voting stays blind. */
export function mockImageSvg(seed: string, aspect: string, label: string): Buffer {
  const rng = rngFrom(seed);
  const { w, h } = aspectDims(aspect);
  const hue = rng.int(0, 359);
  const c1 = `hsl(${hue} 55% 22%)`;
  const c2 = `hsl(${(hue + rng.int(30, 90)) % 360} 60% 42%)`;
  const shapes = Array.from({ length: 6 }, () => {
    const cx = rng.int(0, w);
    const cy = rng.int(0, h);
    const r = rng.int(Math.round(h / 12), Math.round(h / 3));
    const o = (0.12 + rng.next() * 0.3).toFixed(2);
    return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="hsl(${(hue + rng.int(0, 120)) % 360} 70% 65%)" opacity="${o}"/>`;
  }).join("");
  const esc = label.replace(/[<&>"]/g, "");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></linearGradient></defs>
<rect width="100%" height="100%" fill="url(#g)"/>${shapes}
<rect x="0" y="${h - 44}" width="${w}" height="44" fill="rgba(0,0,0,0.45)"/>
<text x="14" y="${h - 16}" font-family="sans-serif" font-size="16" fill="#fff">${esc} · mock placeholder</text></svg>`;
  return Buffer.from(svg, "utf8");
}

const VARIANTS = ["openai", "gemini", "claude", "golden"];
export function mockVideoBytes(seed: string): Buffer {
  const variant = rngFrom(seed).pick(VARIANTS);
  const file = path.resolve(process.cwd(), "assets", `placeholder-${variant}.mp4`);
  return fs.readFileSync(file);
}
