# Plan: brand assets, product images and setting images

Agreed 2026-11-28. Not built yet. Build and test in mock mode first (mock mode is on).

## Why

The realistic coffee ad (run `71e76df0-…`) looked real, but the product and props drifted between
shots (mug colour changed, the bag said "EMBER & OAK" in one shot and "COFFEE" in another), and
nothing tied the ad to the real product. Keyframes were generated from text alone, so every shot
reinvented the product and the room.

## What changes

### 1. Brief: "Brand assets" (optional upload)
- Upload **product photos** (one or more angles) and a **logo** on the brief.
- Stored in `data/media`, referenced from the brief (PNG / JPG / WebP; size limit to decide, e.g. 10 MB each).
- Brief snapshot in each run records which asset files were used.

### 2. New stage: Product image (image, all image vendors)
- Makes a clean **product reference sheet** (several angles, plain background).
- With uploaded photos: generated **using the photos as references** (the user chose this over using
  the photos directly), so vendors can be compared on how faithfully they reproduce the real product.
- Without uploads: generated from the product description.
- Needs image-reference input for both image vendors (Gemini image: yes; OpenAI image: check the edits / reference-image API).

### 3. Setting images (decided: per camera angle, consistent per location)
- The **Scene** stage outputs a list of distinct **locations** and which shots happen in each.
- **Location master**: one wide, empty establishing image per location.
- **Shot setting**: one empty-set image per shot, from that shot's camera angle (from the Camera
  stage), generated **with the location master as a reference** so overlapping angles stay consistent.

### 4. Keyframes built from references
- Each keyframe gets: the shot setting image, the character sheets of the people in the shot, and the
  product sheet (plus the text prompt). Keeps product, people and room consistent.

### 5. Video
- Still starts on the keyframe; Omni references become the cast in the shot **plus the product sheet**
  (Omni allows up to 6 reference images).

### 6. Logo: end card only (decided)
- Add a final branded **end card**: product + logo + the brand's end line.
- The "no on-screen text or logos" rule is lifted **for the end card only**.
- Open detail: generate the end card as an image (then a short video clip from it), or composite the
  real logo with ffmpeg so it is pixel-exact. Pixel-exact compositing is the safer default for a real logo.

## Pipeline order after the change

brief (+ assets) → script → cast → scene (locations) → actions → lighting → camera →
character sheets + product sheet + location masters → shot settings → keyframes → video (+ end card)

## Cost impact (rough, Gemini images at ~$0.034)
+1 product sheet, +1–3 location masters, +3–5 shot settings per pipeline: about +$0.20 (Gemini)
or +$0.60 (OpenAI images) per pipeline. Video cost unchanged.

## Open items carried over
- `npm run dev` reload loop is unresolved (production build works: `npm run build && npx next start -p 3100`).
- All work since the start of the project is uncommitted in git.
- Monthly real spend $16.46 of the $20 cap (`MONTHLY_BUDGET_USD`).
