import { guard, ok } from "@/lib/api";
import { leaderboard } from "@/lib/stats/votes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = () => guard(() => ok(leaderboard()));
