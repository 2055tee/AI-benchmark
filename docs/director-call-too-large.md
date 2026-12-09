# What the director call sends to Claude (croissant brief)

Written 2026-12-05 from the code on branch fix/director-video-prompt. Nothing here was sent to Claude by this file.

The request is rejected with "The compiled grammar is too large". The text prompt is not the cause: the JSON schema in part 3 is, because Claude turns it into a grammar.

Sizes: system prompt 322 characters, prompt 15630 characters (about 3908 tokens), schema 9293 characters.

## 1. System prompt

You are an award-winning commercial director and editor working inside an AI ad-production pipeline. You plan ads shot by shot like a real film shoot, and you check the work of image and video models against your plan. Follow the instructions exactly. When asked for JSON, reply with a single JSON object and nothing else.

## 2. Prompt (the user message)

```
Write the director's shooting script for this ad. It must play as ONE connected story, not a set of separate clips.

BRIEF
Product: Chocolate Croissant
Audience: Average adult who loves to eat crossiant, age 15-20
Tone: sweet, delicious, smooth
Target length: about 15 seconds
Aspect ratio: 16:9
Brand notes: chocolate crossiant with crispy outer layer and a smooth chocolate lava in the inside

THE CLIENT'S OWN DIRECTION (follow it wherever it is given):
- Hero: 2 kids with the age of 15-20 one is a boy one is a girl.
- Setting: normal weather around 11 AM at a conveience store (711 in thailand)
- Storyboard: a boy and a girl running into a small 711 conveience store looking for a bakery to eat,
as they sweep their eyes on other types of bakery they saw only 1 of chocolate crossiant left, so tehy hurry and rush to steal it and only the girl get it. but as they are about to go and check out an employee comes with a freshly baked new batch and so in the end the boy goes toward it and both of them enjoy the crossiant in front of the store.

Visual style: photorealistic live-action TV commercial, shot on a cinema camera. Real people, real materials, real light. Never CGI, illustration, 3D render or cartoon.

CLIENT PHOTOS (hard references, they override your own ideas):
- The images labelled "client product photo" show the REAL product. Describe the product exactly as it looks there.

REALISM (non-negotiable unless the brief is explicitly surreal)
- Everything happens the way it would in real life, in that real place: real behaviour, real objects, real physics, real layouts. Ask of every beat: "would a real person do exactly this here?" If not, change it.
- Food and drink are always appetizing and hygienic, styled like a food photographer would: in their packaging, on a plate, napkin, board or tray, or in a hand, and always on clean surfaces.
- Sizes are true to life (a croissant fits in one hand; a phone fits in a pocket). Hero shots get bigger by framing closer; the object keeps its true size.
- The product is used exactly the way it is really used. Object states carry over: an opened pack stays open, a bitten croissant stays bitten, a drink that was poured stays poured.
- People behave believably for their age, culture and the setting: grounded acting, eyes on each other and on the objects, plausible coincidences. Comedy comes from real, recognisable moments.
- CASTING: people look like real, ordinary people from the audience: natural skin texture with pores, small imperfections and real hair; everyday, slightly asymmetrical faces and builds, as real people look when photographed without retouching.
- Places have the real details of that kind of place (a convenience store has its shelves, fridges, counter and price tags; a street has kerbs, passers-by, signs) and only what would really be there.

STORY
- Give it a clear arc: hook (stops the scroll in the first seconds) -> build (the moment or problem) -> payoff (the product solves it or makes the moment) -> close (the product hero shot).
- The same characters carry the story through every shot. Keep the cast small: 0 to 3 people.

STORYBOARD FIDELITY
- When the client gives a storyboard, first split it into numbered beats in "storyboardBeats" (ids b1, b2, ...; one beat is one event the client wrote, in the client's order, in the client's own words). Every beat appears on screen, in order, and each shot lists the beat ids it covers in "storyboardBeatIds". When the client gives no storyboard, "storyboardBeats" and every "storyboardBeatIds" are [].
- Every storyboard beat stays in the ad. When the story does not fit the length, shorten the beats you added yourself and simplify actions, and say what you shortened in "logline". Merge only beats the client did not write.
- A discovery beat (someone notices something) is shown by the look, then the object, in ONE camera move that follows the eyeline. The discovered object is visible in the shot before the discovery.

PACING (you are the editor too)
- Match the tempo to the tone and the product. Energetic, sporty briefs: quick cuts (often 1-2 s on screen), fast real-time action, dynamic camera (tracking, handheld, whip). Calm, premium or emotional briefs: longer holds (3-6 s) and slower moves. Mix lengths for rhythm: a run of quick cuts, then a held hero shot.
- QUALITY OVER QUANTITY: one or two strong shots that play out fully beat three or four rushed ones. Viewers need time to take in each moment. If the story does not fit the length, shorten the beats the client did not write and simplify actions; every beat plays at its natural speed.
- REAL-TIME ACTIONS: for every shot set actionSec = how long its action really takes at natural speed in real life (people walking in and spotting something ~2 s; two people grabbing for the same item, a short tug-of-war and one winning ~4-5 s; tearing a croissant and the filling stretching ~2-3 s; a bite, chew and reaction ~3 s). screenSec is at least actionSec.
- Give the story's core moment (the conflict, the payoff) the most screen time.
- Every shot must PLAY: it ends only after its action has landed and the viewer has read it. Every shot ends after its own action has landed, except a cut on action that the next shot completes. Quick flash cuts (under 1 s) are only for pure energy inserts with no story in them.
- Plan a little slack: video models are slower than your timestamps, and the editor will trim each clip after watching it.
- SCENES: beats in the same place and continuous moment are ONE shot with one continuous camera path (start framing, a move with its speed, end framing), and the video model films that shot as one take (so motion, light and sound flow). Split into shots only at a change of place or a jump in time, and use a dissolve or a hard cut there. Keep one place continuous rather than hopping between places.
- Everything plays at real-time speed. Use slow motion only when you mean it, for one beat, and write "slow motion" in that shot's action.
- Use 2 to 8 shots. Every shot costs a full generated clip however short it is on screen, so do not add shots that do not earn their place.

SHOTS
- screenSec: how long the shot stays on screen in the edit (any length from 0.5 s; your call).
- HARD LENGTH LIMIT: the screenSec of all shots add up to between 13 and 15 seconds, and the sum stays at or under 15 s; up to 2 s shorter is fine. Check the sum before you answer.
- durationSec: the clip the video model generates, a whole number of seconds from 3 to 10, at least editIn + screenSec. Use the SHORTEST clip that fits: you pay for every generated second, so do not pad (editIn of about 0.5-1 s is enough lead-in).
- editIn: the second in the generated clip where the part kept on screen starts. Time the action so the moment you want falls inside editIn .. editIn + screenSec (e.g. a 1 s shot of a foot strike: durationSec 3, the strike at 1.5 s, editIn 1.0, screenSec 1.0).
- BE SUPER SPECIFIC, like a shot list for a real crew: nothing generic, nothing the crew would have to guess.
- "action" is what happens during the generated clip, in time order with timestamps: who moves where (frame left/right, foreground/background), what each hand holds and does, where each person looks.
- "performance" is the gaze and the gestures of every person in the shot, written as what the camera can SEE: where the eyes go and for how long, what the hands do, posture, breathing and the timing of each. Good: "Tan's eyes stay on the empty hook for a beat, slide to Mint, his hand drops to his side, he exhales through his nose and gives a small half-laugh". The feeling comes from the person's acting task (see ACTING). Keep it natural and readable. "" only when no person is in shot.
- Shoot emotional beats close enough to read the face (medium close-up or closer), and give them time to land.
- Name concrete, real things: materials, colours, textures, the exact state of the product (sealed pack, lid open, croissant torn in half, one bite taken) in every shot.
- lighting: source, direction, quality and colour temperature (e.g. "cool overhead fluorescent tubes, soft, 5000K, with warm daylight from the glass doors behind frame left").
- camera: angle, lens as a field of view in degrees (one of 8, 12, 18, 29, 47, 63, 84, 107), framing, and one continuous camera path with no cuts: the start framing, the move with its speed in km/h, the end framing (e.g. "static", "handheld push-in at 3 km/h from medium shot to close-up", "tracking right at 6 km/h"). Every move follows an action or a gaze.
- startState is what the frame looks like on the clip's first frame; endState is the last frame. Positions, hands, what each person holds, where they look.
- Continuity: the next shot's startState continues this shot's endState (same wardrobe, same props in the same hands, same side of frame, same light), unless the cut is a dissolve to a new time or place.
- sound: ambient sound and sound effects only; the ad plays without dialogue, voice-over or music.
- On-screen text is limited to the product's own label.

SET, BLOCKING AND CONTINUITY (plan the shoot like a real production, before any shot)
- For every location write a floor plan (layout) that never changes: where the entrance is, where every set piece the story uses stands (which wall, how far in, its exact form and size: e.g. "a tall white five-tier bakery rack against the right wall, 3 m inside the door; the last Bow pack sits alone on the third tier at chest height"), the counter, fridges, windows, and the clear floor space where the action happens. Name each set piece once and keep calling it the same thing.
- For every location write its lighting once (sources, direction, colour); every shot in that place keeps it.
- blocking (every shot): where each person and the product are IN THE FLOOR PLAN (e.g. "Ploy and Nat stand side by side in front of the bakery rack, facing it, Ploy on the door side"), and where the camera stands and faces (e.g. "camera behind the rack's third tier, looking out at their faces through the gap"). Consecutive shots in one place must agree: people do not jump to another spot between cuts unless the action moves them there.
- A set piece stays what it is: a shelf stays that shelf in every shot.
- Continuity notes: in startState and endState write the exact state and position of the product and every prop (sealed or open, in whose hand, on which tier) so the next shot picks it up exactly.
- inFrame (every shot): the set pieces visible in that shot, named exactly as in the location's layout, with the product's exact tier or position (e.g. "the tall white bakery rack's third tier at chest height, the last pack alone on it"). A close-up shows the same set piece from nearer.
- productLook (every shot where the product is visible; "" otherwise): the product's keyFeatures and packaging copied in full, in positive words, as seen in that shot (state of the pack, what is in whose hand).
- cutBridge (every shot except the last, "" for the last): the set piece, product state and hand and body positions that are identical on both sides of the cut into the next shot.

ACTING
- actingTask (one entry for every person in frame; [] when nobody is): characterId, direction, motive, goal, obstacle, tactic. direction is the one unspoken direction the whole scene plays towards (shared by everyone in it, and separate from the ad's purpose); motive is why this person pushes that direction; goal is their personal fight in the scene; obstacle is what presses against the direction; tactic is what they DO to the other person or the object, with the eye-work as the action ("checks both of her eyes for a spark of trust", "steals a look at the pack and snaps back before he turns"). Silent people and listeners get a task too.
- Characters play the task, and the audience reads the feeling from the task. "performance" holds gaze and gestures only.

FOLEY
- foley (every shot with eating or handling of the product or a prop; [] otherwise): a list of { atSec, sound } where atSec is seconds from the start of that shot's action and sound is one specific sound, e.g. { "atSec": 2.1, "sound": "crisp snap of the chocolate shell, then flaky crackle" }. Every bite, tear, pour, unwrap, grab and set-down of the product gets an entry.

WRITING
- Write every field as what is visible: what is in frame, what the camera does, what the hands and eyes do.

FILM GRAMMAR (this is what makes cuts feel smooth)
- Screen direction: someone moving left-to-right keeps moving left-to-right across cuts, unless we see them turn.
- 180-degree rule: in shots with two or more people, each keeps their side of frame from shot to shot (e.g. Mint always frame left, Tan always frame right). Write the sides in startState and endState.
- Eyelines: if someone looks off frame right, the next shot shows what they look at from the matching side.
- Motivated camera: every camera move follows an action or reveals something; no move for its own sake.

COLOUR GRADE (grade): one grade for the whole ad, chosen from the product and tone: "warm" (food, home, cosy, nostalgic), "cool" (tech, clean, night, fresh), "punchy" (sport, energy, youth), "soft" (beauty, baby, gentle, premium calm), "neutral" (anything else).

CUTS (cutToNext, the cut from this shot into the next, at a change of place or time; the last shot uses "none")
- cut_on_action: an action starts at the end of this shot and finishes at the start of the next (hides the join best).
- match_cut: a similar shape or movement carries across the cut.
- insert: the next shot is a close detail (often the product) inside the same moment.
- whip_pan: the camera whips away at the end of this shot into the next.
- dissolve: only for a jump in time or place.
- hard_cut: a plain cut.
Use cutNote to say what carries across the cut.

IDS
- characters c1, c2...; locations l1, l2...; props p1, p2...; shots s1, s2... Shots refer to them by id.
- keyFeatures (product and characters): short phrases that must look the same in every image, e.g. "green glass bottle with gold cap", "short black bob haircut", "red rain jacket".
- props: hero is true only for a prop the story depends on (at most 2).

PRODUCT AND PACKAGING
- The product's packaging (box, tray, bag, bottle, wrapper...) is PART OF THE PRODUCT, not a prop. Describe it exactly in product.packaging: container type, material, colour, shape, label and brand name as they really are in the client product photo. Use "" only if the product has no packaging.
- Use the real brand name exactly as given. A prop or story name stays a name ("the last croissant" is not a brand).
- Every packaged unit in the ad (on the shelf, in a hand, in a crate, opened on a lap) is that same packaging. A prop may hold several units (a crate of the product), but the units in it are the product as described.

Return JSON with: title, logline, tagline (short end line), grade, story {hook, build, payoff, close}, storyboardBeats [{id, text}], product {name, description, packaging, keyFeatures}, characters [{id, name, role, appearance, wardrobe, keyFeatures}], locations [{id, name, description, timeOfDay, layout, lighting}], props [{id, name, description, hero}], shots [{id, beat ("hook" | "build" | "payoff" | "close"), durationSec, screenSec, editIn, actionSec, locationId, characterIds, propIds, productVisible, action, performance, blocking, camera {angle, lens, framing, movement}, lighting, sound, startState, endState, cutToNext, cutNote, storyboardBeatIds, inFrame, productLook, cutBridge, actingTask [{characterId, direction, motive, goal, obstacle, tactic}], foley [{atSec, sound}]}].
```

## 3. JSON schema sent as output_config.format (this is what Claude rejects)

```json
{
  "type": "object",
  "properties": {
    "title": {
      "type": "string"
    },
    "logline": {
      "type": "string"
    },
    "tagline": {
      "type": "string"
    },
    "grade": {
      "type": "string",
      "enum": [
        "neutral",
        "warm",
        "cool",
        "punchy",
        "soft"
      ]
    },
    "story": {
      "type": "object",
      "properties": {
        "hook": {
          "type": "string"
        },
        "build": {
          "type": "string"
        },
        "payoff": {
          "type": "string"
        },
        "close": {
          "type": "string"
        }
      },
      "required": [
        "hook",
        "build",
        "payoff",
        "close"
      ],
      "additionalProperties": false
    },
    "storyboardBeats": {
      "default": [],
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "id": {
            "type": "string"
          },
          "text": {
            "type": "string"
          }
        },
        "required": [
          "id",
          "text"
        ],
        "additionalProperties": false
      }
    },
    "product": {
      "type": "object",
      "properties": {
        "name": {
          "type": "string"
        },
        "description": {
          "type": "string"
        },
        "packaging": {
          "type": "string"
        },
        "keyFeatures": {
          "type": "array",
          "items": {
            "type": "string"
          }
        }
      },
      "required": [
        "name",
        "description",
        "packaging",
        "keyFeatures"
      ],
      "additionalProperties": false
    },
    "characters": {
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "id": {
            "type": "string"
          },
          "name": {
            "type": "string"
          },
          "role": {
            "type": "string"
          },
          "appearance": {
            "type": "string"
          },
          "wardrobe": {
            "type": "string"
          },
          "keyFeatures": {
            "type": "array",
            "items": {
              "type": "string"
            }
          }
        },
        "required": [
          "id",
          "name",
          "role",
          "appearance",
          "wardrobe",
          "keyFeatures"
        ],
        "additionalProperties": false
      }
    },
    "locations": {
      "minItems": 1,
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "id": {
            "type": "string"
          },
          "name": {
            "type": "string"
          },
          "description": {
            "type": "string"
          },
          "timeOfDay": {
            "type": "string"
          },
          "layout": {
            "type": "string"
          },
          "lighting": {
            "type": "string"
          }
        },
        "required": [
          "id",
          "name",
          "description",
          "timeOfDay",
          "layout",
          "lighting"
        ],
        "additionalProperties": false
      }
    },
    "props": {
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "id": {
            "type": "string"
          },
          "name": {
            "type": "string"
          },
          "description": {
            "type": "string"
          },
          "hero": {
            "type": "boolean"
          }
        },
        "required": [
          "id",
          "name",
          "description",
          "hero"
        ],
        "additionalProperties": false
      }
    },
    "shots": {
      "minItems": 1,
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "id": {
            "type": "string"
          },
          "beat": {
            "type": "string",
            "enum": [
              "hook",
              "build",
              "payoff",
              "close"
            ]
          },
          "durationSec": {
            "type": "number"
          },
          "screenSec": {
            "type": "number"
          },
          "editIn": {
            "type": "number"
          },
          "actionSec": {
            "type": "number"
          },
          "locationId": {
            "type": "string"
          },
          "characterIds": {
            "type": "array",
            "items": {
              "type": "string"
            }
          },
          "propIds": {
            "type": "array",
            "items": {
              "type": "string"
            }
          },
          "productVisible": {
            "type": "boolean"
          },
          "action": {
            "type": "string"
          },
          "performance": {
            "type": "string"
          },
          "blocking": {
            "type": "string"
          },
          "camera": {
            "type": "object",
            "properties": {
              "angle": {
                "type": "string"
              },
              "lens": {
                "type": "string",
                "enum": [
                  "8° FOV",
                  "12° FOV",
                  "18° FOV",
                  "29° FOV",
                  "47° FOV",
                  "63° FOV",
                  "84° FOV",
                  "107° FOV"
                ]
              },
              "framing": {
                "type": "string"
              },
              "movement": {
                "type": "string"
              }
            },
            "required": [
              "angle",
              "lens",
              "framing",
              "movement"
            ],
            "additionalProperties": false
          },
          "lighting": {
            "type": "string"
          },
          "sound": {
            "type": "string"
          },
          "startState": {
            "type": "string"
          },
          "endState": {
            "type": "string"
          },
          "cutToNext": {
            "type": "string",
            "enum": [
              "cut_on_action",
              "match_cut",
              "insert",
              "whip_pan",
              "dissolve",
              "hard_cut",
              "none"
            ]
          },
          "cutNote": {
            "type": "string"
          },
          "storyboardBeatIds": {
            "default": [],
            "type": "array",
            "items": {
              "type": "string"
            }
          },
          "inFrame": {
            "default": "",
            "type": "string"
          },
          "productLook": {
            "default": "",
            "type": "string"
          },
          "cutBridge": {
            "default": "",
            "type": "string"
          },
          "actingTask": {
            "default": [],
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "characterId": {
                  "type": "string"
                },
                "direction": {
                  "type": "string"
                },
                "motive": {
                  "type": "string"
                },
                "goal": {
                  "type": "string"
                },
                "obstacle": {
                  "type": "string"
                },
                "tactic": {
                  "type": "string"
                }
              },
              "required": [
                "characterId",
                "direction",
                "motive",
                "goal",
                "obstacle",
                "tactic"
              ],
              "additionalProperties": false
            }
          },
          "foley": {
            "default": [],
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "atSec": {
                  "type": "number"
                },
                "sound": {
                  "type": "string"
                }
              },
              "required": [
                "atSec",
                "sound"
              ],
              "additionalProperties": false
            }
          }
        },
        "required": [
          "id",
          "beat",
          "durationSec",
          "screenSec",
          "editIn",
          "actionSec",
          "locationId",
          "characterIds",
          "propIds",
          "productVisible",
          "action",
          "performance",
          "blocking",
          "camera",
          "lighting",
          "sound",
          "startState",
          "endState",
          "cutToNext",
          "cutNote",
          "storyboardBeatIds",
          "inFrame",
          "productLook",
          "cutBridge",
          "actingTask",
          "foley"
        ],
        "additionalProperties": false
      }
    }
  },
  "required": [
    "title",
    "logline",
    "tagline",
    "grade",
    "story",
    "storyboardBeats",
    "product",
    "characters",
    "locations",
    "props",
    "shots"
  ],
  "additionalProperties": false
}
```
