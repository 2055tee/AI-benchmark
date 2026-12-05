/**
 * The cast: every person who appears in the ad. Pure helpers, safe to use on server and client.
 *
 * The Character stage outputs `{ characters: CastMember[] }`, and the Actions stage lists for every
 * shot which cast members appear in it. Older runs stored a single character object and actions
 * without a cast list; they are read as a cast of one who appears in every shot.
 */
export interface CastMember {
  id: string;
  name: string;
  role: string;
  appearance: string;
  wardrobe: string;
  personality: string;
  consistencyTokens: string[];
}

export const MAX_CAST = 3;

export function castOf(characterOutput: unknown): CastMember[] {
  const out = characterOutput as any;
  if (!out || typeof out !== "object") return [];
  if (Array.isArray(out.characters)) return out.characters.filter((c: any) => c && c.id);
  if (out.name) return [{ id: "c1", role: "main", ...out }]; // legacy single character
  return [];
}

/** The cast members who appear in a shot, per the Actions stage. Legacy actions without a list: everyone. */
export function shotCast(characterOutput: unknown, actionsOutput: unknown, shotId: string): CastMember[] {
  const cast = castOf(characterOutput);
  const shot = ((actionsOutput as any)?.shots as any[] | undefined)?.find((s) => s.shotId === shotId);
  if (!shot || !Array.isArray(shot.characters)) return cast;
  const ids = new Set<string>(shot.characters);
  return cast.filter((c) => ids.has(c.id));
}

export function tokensOf(c: CastMember): string {
  return Array.isArray(c.consistencyTokens) ? c.consistencyTokens.join(", ") : "";
}

/** "Theo (tokens…); Mia (tokens…)", or a clear note when no one is on screen. */
export function castLine(members: CastMember[]): string {
  if (!members.length) return "no people on screen in this shot";
  return members.map((c) => `${c.name} (${tokensOf(c)})`).join("; ");
}
