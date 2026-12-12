import type { Vendor } from "@/config/models";

export type DirectorStyle = "realistic" | "creative";

export interface DirectorVendors {
  /** writes the script, the character sheets, the shot breakdown, and does every check and pick */
  script: Vendor;
  /** reference images and keyframes */
  image: Vendor;
  /** one clip per shot */
  video: Vendor;
}

export interface DirectorConfig {
  vendors: DirectorVendors;
  models: { script: string; image: string; video: string };
  style: DirectorStyle;
  /** only on runs made before the cap was removed (2026-12-05); never enforced now */
  runCapUsd?: number;
  /** allowed shot length: at least 4 s and within the video model's clip range */
  shotSec: { min: number; max: number };
  /** regenerations allowed after a failed check (the user's rule: one) */
  maxRegenerations: number;
  /**
   * Make a video take again automatically when it fails the video check. Off (and undefined on older runs) since
   * 2026-12-08, the user's rule: a failed take is kept and flagged, and the human review decides what to re-roll.
   * Image checks still regenerate once (maxRegenerations).
   */
  retryVideo?: boolean;
  /**
   * "scene" (default since 2026-12-01): shots in one place and moment are generated as ONE continuous take;
   * "shot": one clip per shot (runs made before scenes have no value here, which means "shot").
   */
  unit?: "shot" | "scene";
  /** longest take the video model makes in scene mode (seconds) */
  sceneMaxSec?: number;
  /**
   * The reviewer's rewrites of shots' actions, by shot id (added 2026-12-08). The stored script stays as the
   * director wrote it; these are applied over it wherever the run loads its script, so re-rolls use them.
   * Only the steps and the cast change: timing (screen time, clip length) stays, so the scenes keep their ids.
   */
  scriptEdits?: Record<string, ShotEdit>;
  /** "Fix scene" proposals waiting for the reviewer's choices, by scene id (added 2026-12-11) */
  sceneFixes?: Record<string, SceneFix>;
}

/** A step as the script holds it. */
export interface FixStep {
  sec: number;
  what: string;
}

/**
 * One step of a scene that must change before the next take: a note against the script ("contradiction", one
 * option), or a step the video model cannot do ("hard", three options and more on request).
 */
export interface FixIssue {
  id: string;
  shotId: string;
  /** the step's number in its shot (1..) when the issue was found */
  step: number;
  /** the step's text then: applying refuses when the script has changed since */
  beat: string;
  kind: "contradiction" | "hard";
  /** the note it comes from (none: from the video check or the reviewer's request) */
  noteId?: string;
  why: string;
  /** the current choices; each replaces the one step */
  options: FixStep[][];
  /** every option shown before this round (so "more options" never repeats them) */
  seen: string[];
  /** how many rounds of options there have been */
  rounds: number;
  /** the reviewer's own version and the verdict on it */
  mine?: { text: string; hard: boolean; why: string; steps: FixStep[] };
}

export interface SceneFix {
  createdAt: number;
  summary: string;
  issues: FixIssue[];
  /** notes about looks only: they stay notes for the take */
  lookNoteIds: string[];
  /** the issue whose options are being made now, if any */
  pending?: string;
}

/** The reviewer's answer to one issue. */
export type FixChoice = { issueId: string; pick: number } | { issueId: string; pick: "mine" } | { issueId: string; pick: "keep" };

/** One shot as the reviewer rewrote it (see DirectorConfig.scriptEdits). */
export interface ShotEdit {
  /** every action of the shot, in order, with its natural length in seconds */
  actionSteps: { sec: number; what: string }[];
  /** the people in the shot (character ids of the script) */
  characterIds: string[];
  editedAt: number;
  /** who wrote it: the reviewer by hand, or the director from the reviewer's notes ("Rewrite with the director") */
  by?: "reviewer" | "director";
  /** the director's own words on what it changed and why (by: "director") */
  summary?: string;
  /** the notes (ids) the director's rewrite now covers */
  notesUsed?: string[];
}

export interface EstimateLine {
  label: string;
  count: number;
  usd: number;
}
export interface DirectorEstimate {
  lines: EstimateLine[];
  totalUsd: number;
  real: boolean;
}

/** Where a reference image comes from. */
export type RefKind = "character" | "product" | "location" | "prop";

export const DIRECTOR_PHASES = ["script", "references", "breakdown", "keyframes", "video", "stitch", "review"] as const;
export type DirectorPhase = (typeof DIRECTOR_PHASES)[number];

/** A box on the frame, as fractions (0..1) of its width and height. */
export interface NoteBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A reference image a reviewer attached to a note (e.g. the correct product photo). */
export interface NoteRef {
  /** file name in data/media */
  path: string;
  mime: string;
  /** what it shows, e.g. "the product" or "the girl's school bag" */
  label: string;
  /** "scene": only this scene's re-makes; "all": every scene's re-makes from now on */
  scope: "scene" | "all";
}

/** What a scene note points at, beyond its text (stored as JSON on director_notes.detail). */
export interface NoteDetail {
  /** the moment in the scene's own generated clip (not the ad's time) */
  clipTimeSec?: number;
  /** the clip the reviewer marked */
  clipPath?: string;
  /** the wrong spot, drawn on the frame */
  box?: NoteBox;
  /** that frame with the box drawn in red (made by the server) */
  framePath?: string;
  ref?: NoteRef;
}
