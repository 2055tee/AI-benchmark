import { describe, expect, it } from "vitest";
import { applyChoices, normalizeReview, toSteps, withOptions } from "@/lib/director/scenefix";
import { beatOptionsPrompt, sceneReviewPrompt, type SceneFixInput } from "@/lib/director/prompts";

const shots = [
  {
    id: "s4",
    steps: [
      { sec: 1.5, what: "Mai takes two bottles pinched together at the top in her right hand" },
      { sec: 1.5, what: "She pushes the fridge door shut with the back of her left hand" },
    ],
  },
  { id: "s5", steps: [{ sec: 2, what: "Mai opens the bottle with the steel opener" }] },
];

describe("Fix scene: the director's answer becomes choices", () => {
  it("keeps known steps only, one issue per step, 1 option for a clash and 3 for a hard step", () => {
    const fix = normalizeReview(
      {
        issues: [
          { shot: "s5", step: 1, kind: "contradiction", note: 2, why: "The note wants Krit to open it.", options: [["2 | Krit opens the bottle with the steel opener"], ["2 | extra"]] },
          { shot: "s4", step: 2, kind: "hard", note: 1, why: "Back of a hand that holds a bottle.", options: [["1.5 | She bumps the door shut with her hip"], ["1 | The door swings shut", "1 | She turns"], ["bad option"], ["1.5 | Off screen"], ["1.5 | a fourth"]] },
          { shot: "s4", step: 2, kind: "hard", note: 0, why: "duplicate", options: [["1 | x"]] },
          { shot: "s9", step: 1, kind: "hard", note: 0, why: "unknown shot", options: [["1 | x"]] },
          { shot: "s4", step: 7, kind: "hard", note: 0, why: "no such step", options: [["1 | x"]] },
        ],
        lookNotes: [3, 2, 9],
        summary: "Two steps change.",
      },
      shots,
      ["n1", "n2", "n3"],
    );
    expect(fix.issues.map((i) => [i.shotId, i.step, i.kind, i.noteId, i.options.length])).toEqual([
      ["s5", 1, "contradiction", "n2", 1],
      ["s4", 2, "hard", "n1", 3],
    ]);
    expect(fix.issues[1].beat).toBe(shots[0].steps[1].what);
    expect(fix.issues[1].options[1]).toEqual([
      { sec: 1, what: "The door swings shut" },
      { sec: 1, what: "She turns" },
    ]);
    // a note that became an issue is not a looks note too
    expect(fix.lookNoteIds).toEqual(["n3"]);
  });

  it("steps are 1-10 s, at most 3 per option", () => {
    expect(toSteps(["0.2 | quick", "30 | long", "nonsense", "1 | a", "1 | b"])).toEqual([
      { sec: 1, what: "quick" },
      { sec: 10, what: "long" },
      { sec: 1, what: "a" },
    ]);
  });

  it("the reviewer's own version: doable becomes their choice; too hard brings a new round of simpler options", () => {
    const fix = normalizeReview({ issues: [{ shot: "s4", step: 2, kind: "hard", note: 0, why: "w", options: [["1.5 | a"], ["1.5 | b"], ["1.5 | c"]] }], lookNotes: [], summary: "" }, shots, []);
    const issue = fix.issues[0];
    const ok = withOptions(issue, { hard: false, why: "", options: [["1.5 | She bumps the door shut with her hip"]] }, "she bumps it with her hip");
    expect(ok.mine).toEqual({ text: "she bumps it with her hip", hard: false, why: "", steps: [{ sec: 1.5, what: "She bumps the door shut with her hip" }] });
    expect(ok.options).toEqual(issue.options);
    expect(ok.rounds).toBe(1);
    const no = withOptions(issue, { hard: true, why: "Fingers.", options: [["1.5 | a"], ["1.5 | d"], ["1.5 | e"], ["1.5 | f"]] }, "she pinches them");
    expect(no.mine).toMatchObject({ text: "she pinches them", hard: true, why: "Fingers." });
    // an option already shown is never offered again
    expect(no.options.map((o) => o[0].what)).toEqual(["d", "e", "f"]);
    expect(no.seen).toEqual(["1.5 | a", "1.5 | b", "1.5 | c"]);
    expect(no.rounds).toBe(2);
    expect(() => withOptions(issue, { hard: false, why: "", options: [["1.5 | a"]] }, "")).toThrow(/no new options/);
  });
});

describe("Fix scene: the reviewer's choices go into the steps", () => {
  const fix = normalizeReview(
    {
      issues: [
        { shot: "s4", step: 1, kind: "hard", note: 0, why: "", options: [["1.5 | She takes one bottle in each hand"], ["1 | x"], ["1 | y"]] },
        { shot: "s4", step: 2, kind: "hard", note: 1, why: "", options: [["1 | She turns", "1 | The door swings shut"], ["1 | z"], ["1 | w"]] },
        { shot: "s5", step: 1, kind: "contradiction", note: 2, why: "", options: [["2 | Krit opens the bottle"]] },
      ],
      lookNotes: [],
      summary: "",
    },
    shots,
    ["n1", "n2"],
  );

  it("replaces each chosen step (an option may be two steps), leaves kept ones", () => {
    const r = applyChoices(shots, fix, [
      { issueId: "i1", pick: 0 },
      { issueId: "i2", pick: 0 },
      { issueId: "i3", pick: "keep" },
    ]);
    expect(r.steps.s4.map((s) => s.what)).toEqual(["She takes one bottle in each hand", "She turns", "The door swings shut"]);
    expect(r.steps.s5).toBeUndefined();
    expect(r.used.map((i) => i.noteId)).toEqual([undefined, "n1"]);
  });

  it("refuses a step that changed since, and an unknown choice", () => {
    const changed = [{ ...shots[0], steps: [{ sec: 1, what: "Something else" }, shots[0].steps[1]] }, shots[1]];
    expect(() => applyChoices(changed, fix, [{ issueId: "i1", pick: 0 }])).toThrow(/changed since/);
    expect(() => applyChoices(shots, fix, [{ issueId: "i1", pick: "mine" }])).toThrow(/No such choice/);
    expect(() => applyChoices(shots, fix, [{ issueId: "i9", pick: 0 }])).toThrow(/Unknown issue/);
  });
});

describe("Fix scene prompts", () => {
  const input: SceneFixInput = {
    sceneId: "sc3",
    logline: "Mai shares cold Coke with friends.",
    characters: [{ id: "c1", name: "Mai", role: "lead" }],
    shots: [{ id: "s4", screenSec: 3.6, framing: "medium", people: ["Mai"], startState: "at the fridge", endState: "door shut", steps: shots[0].steps }],
    notes: [{ text: "Mai shuts the door with the back of her left hand", where: "at 2.7 s of the clip" }],
    failed: [
      { take: "The latest take", items: ["door push (2.3-3.3 s: wrong hand)"] },
      { take: "The take before it", items: ["door push (wrong hand)"] },
    ],
    ask: "",
  };

  it("the review shows the notes, both takes' failures and what video models get wrong", () => {
    const p = sceneReviewPrompt(input);
    expect(p).toContain("1. Mai shuts the door with the back of her left hand (at 2.7 s of the clip)");
    expect(p).toContain("The take before it:\n- door push (wrong hand)");
    expect(p).toContain("two or more objects held in one hand");
    expect(p).toContain("A step that failed in two takes is hard");
    expect(p).toContain("2. 1.5 | She pushes the fridge door shut");
  });

  it("the options call judges the reviewer's version, or asks for new options without repeats", () => {
    const judge = beatOptionsPrompt({ ...input, shotId: "s4", step: 2, why: "Back of a hand.", mine: "She bumps it with her hip", seen: [] });
    expect(judge).toContain("THE REVIEWER'S OWN VERSION OF THE STEP\nShe bumps it with her hip");
    expect(judge).toContain("THE STEP: shot s4, step 2: 1.5 | She pushes the fridge door shut");
    const more = beatOptionsPrompt({ ...input, shotId: "s4", step: 2, why: "Back of a hand.", mine: "", seen: ["1.5 | a"] });
    expect(more).toContain("THREE new, different versions");
    expect(more).toContain("ALREADY PASSED OVER (do not repeat them)\n- 1.5 | a");
  });
});
