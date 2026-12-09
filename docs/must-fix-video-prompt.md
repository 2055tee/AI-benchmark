# MUST FIX: the video prompt overwhelms the video model (agreed 2026-12-08)

## Status: built 2026-12-08, not committed, not yet tried on a paid run
- `src/lib/director/assemble.ts`: `takePrompt()` writes the 7 parts in code (no model call), and `fillReferences()`
  fills REFERENCES and the `(<IMAGE_REF_n>)` tags after each person's name, once makeClip has chosen the images. Omni then adds
  no image list of its own (`refsInPrompt`). Seedance gets `[Image n]`, and people with no image are described in a line of words.
- Measured on the Coke script of run 74671375 (an old, wordy script): 242-515 words per take, down from about 5,000.
  New scripts have word caps on every field, so they will come out shorter.
- Gone: the shot breakdown call and the per-take "beats" call (both Claude at high effort); the craft text and the
  `useCraftText` option; the old per-shot keyframe checklist.
- The director's script is now shorter too. It no longer asks for performance, inFrame, productLook, cutBridge
  or actingTask (stored scripts keep them), and it has word caps per field plus a new `avoid` list taken from the
  brief's never-rules. The video check asks only about the right people (no extras), every beat on the take clock, the product,
  the set staying put, no glitches, the avoid list, real-time speed and live action. Image checks have one short fact per item.
- Storyboard panel captions are written by code from the script (about 40 words each).
- Still to do: the ~$1.50 A/B test below (it needs the user's go-ahead).

## Why
Coke run 74671375: each Omni take got about 5,000 words (28,000 characters) for a 15 s clip. Only about a quarter of that
was the action (BEATS). Omni kept the overall picture (faces from the references, label text, acting tone, real-time
speed) but dropped details and late beats (the cap pop, the second bottle, the auntie behind her counter). Prompt
guides for Omni Flash describe a short director's brief: one clear camera move and one clear action per shot. The
video check also graded every one of those 5,000 words, so most "failures" were details nobody notices (fan colour,
stool position).

## The frame: every video model's prompt has these 7 parts, written by code, about 300-500 words in total
1. **Overall**: ratio, clip length, one continuous take (or "two shots joined by a cut"), cinematic framing, live
   action. No subtitles or on-screen text, no voice-over, no dialogue, no music.
2. **References**: built by code AFTER the images are chosen (Omni takes at most 8), so every number is an image that
   was really sent: `IMAGE_REF_1 = Mai (hero)`, `IMAGE_REF_6 = the table, close view`, `IMAGE_REF_7 = the shop front, wide`.
   One rule: the images override the model's own ideas; faces, clothes, set and product match them. Seedance (refuses
   images of people): each person in one line of words instead.
3. **Style**: live action, the grade, and the lighting in one or two lines.
4. **Camera**: the look of the whole ad: camera body, lens character, depth of field, grain, handheld or not.
5. **Breakdown**: `x-y s · shot sN · beat bN:` what happens, each person tagged with their image
   ("Mai (IMAGE_REF_1) raises her bottle"), the shot's framing, lens and movement. The first line is the opening frame.
   Every beat lasts at least 1.5 s.
6. **Audio**: the ambient sound of the place plus the 2-4 sounds that matter, with their times.
7. **Negative**: about 6 short, concrete items (long "don't" lists prime the model): no subtitles or text, no extra
   people beyond the references, no changing logos or labels, no morphing set, plus the brief's own (e.g. no bottle
   held by the neck), no slow motion unless a beat asks for it.

Dropped from the video prompt: the floor plan (the spot images show the set), the motive/goal/obstacle acting notes,
the long locks and repeated descriptions. (As built, the script also stopped asking for the fields that only fed them.)

## The video check, refocused on the same core
Right people in the right places, every story beat played, product correct, no glitches or morphing, real-time speed.
Not set details such as a fan's colour.

## Proof before trusting it
A/B on one scene (e.g. the toast): the same references, one take with the old 5,000-word prompt and one with the new
~400-word prompt. About $1.50; needs the user's go-ahead.

## Example (toast scene, about 230 words)
```
OVERALL: 16:9, 7 s, one continuous take, cinematic framing. Live action. No subtitles, no on-screen text, no voice-over, no dialogue, no music.
REFERENCES (match them exactly; they override your own ideas): IMAGE_REF_1 Mai, hero · IMAGE_REF_2 Lek, the rider · IMAGE_REF_3 Beam · IMAGE_REF_4 Fah · IMAGE_REF_5 Auntie Noi · IMAGE_REF_6 the Coca-Cola bottle · IMAGE_REF_7 the folding table, close view · IMAGE_REF_8 the shop front, wide.
STYLE: photoreal, warm grade, hot late-afternoon sun, warm rim light on faces and bottles.
CAMERA: cinema camera, anamorphic look, shallow depth of field, natural handheld.
BREAKDOWN:
0.0-2.0 s (s6, b6): seated eye-level, 47°. Beam (REF_3) left, Fah (REF_4) back, Mai (REF_1) right, Lek (REF_2) front-right on a stool; each holds an open sweating bottle (REF_6) around its body. Auntie Noi (REF_5) behind her counter inside the shop.
2.0-4.5 s: the four bottles meet over the table centre and clink, labels facing out.
4.5-7.0 s: they pull back laughing; Auntie Noi watches from her counter, smiles and nods.
AUDIO: soi ambience, a fan; the glass clink at 2.3 s; warm laughter, no words.
AVOID: subtitles or text, extra people, a second auntie, bottles merging or held by the neck, the set changing.
```
