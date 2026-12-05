import { guard, ok } from "@/lib/api";
import { bestOfMix } from "@/lib/stats/votes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Best-of-mix preset, filled from your own leaderboard (human votes only). */
export const GET = () => guard(() => ok({ bestOfMix: bestOfMix() }));
