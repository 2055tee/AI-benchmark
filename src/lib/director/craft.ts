import type { Vendor } from "@/config/models";

/**
 * Short craft text added to the video prompt. It is distilled from the two Higgsfield skills
 * (docs: higgsfield_skill/), keeping only what does not depend on one video model: write what the
 * camera sees, positive wording, numbers instead of adjectives, light as source + direction + Kelvin,
 * physics, living eyes, the camera as a physical object, one continuous take, the acting-task method.
 * Everything specific to Seedance (@tags, Higgsfield Elements, 30 s timelines, the "4-mechanism"
 * protocol, cut syntax) is left out on purpose.
 */

/** Used for every video vendor. Keep it at 300 words or fewer (a test counts them). */
export const CRAFT_COMMON = `CRAFT
Write what the camera sees: positions, hands, gaze, light, materials. Say what happens and what stays the same.
Use numbers: speeds in km/h (walks at 5 km/h, camera pushes in at 3 km/h), atmosphere in percent or metres (haze visible to 15 metres).
Light: name the source, its direction and its colour temperature in Kelvin (window light from frame left, 5600 K, soft).
Physics: every object has mass and contact. Weight settles into a hand, pastry compresses under a bite, flakes fall under gravity, liquids pour and cling.
People: pore-level skin with natural texture, living eyes that work on a target, visible breath, natural blinks.
Camera: a physical object held by an operator. A handheld camera wobbles slightly and lags half a beat behind its subject. Every camera move follows an action or a gaze.
One continuous take: the camera travels one flowing path (start framing, move with its speed, end framing). Framing changes by moving the camera: pan, tilt, push-in, rack focus. A cut belongs only to a change of place or time. Set, people, product and light stay identical from the first frame to the last.
Acting: every person in frame has an acting task and no expression list. Each person plays the scene's shared unspoken direction for their own motive, towards a goal, against an obstacle, with a tactic: what they do to the other person or the object, with the eye-work as the action (checks both of her eyes for a spark of trust, steals a look and snaps back). A person who notices something looks first, then the camera follows the gaze. Silent people and listeners work on tasks too.`;

/** Added only for Gemini Omni, which already receives the first frame and the reference images. */
export const CRAFT_OMNI = `FOR THIS MODEL
The first frame and the reference images are attached: name people, set and product as in the plan and leave their faces and surfaces to the images.
Describe motion in time order along one continuous camera path from the first frame to the last.
Sound: ambient sound of the place, plus each foley sound at its listed moment.
Play every acting task as written; the eyes carry the performance.`;

// TODO: CRAFT_SEEDANCE (Seedance-specific syntax and structure from the Higgsfield skills) is not written
// yet on purpose. Seedance gets CRAFT_COMMON and the same assembled blocks until it is needed.

/** The craft text for a video vendor. */
export function craftText(vendor: Vendor): string {
  return vendor === "gemini" ? `${CRAFT_COMMON}\n\n${CRAFT_OMNI}` : CRAFT_COMMON;
}
