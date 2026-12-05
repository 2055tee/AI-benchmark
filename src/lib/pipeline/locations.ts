/**
 * Locations: the distinct places the ad happens in. Pure helpers, safe on server and client.
 *
 * The Scene stage outputs `locations: [{ id, name, description, shots }]`. One location master
 * image is made per location, and one shot setting per shot (from that shot's camera angle) using
 * its location master as a reference, so overlapping angles of the same place stay consistent.
 * Older scene outputs have no list; they are read as one location used by every shot.
 */
export interface Location {
  id: string;
  name: string;
  description: string;
  shots: string[];
}

export const MAX_LOCATIONS = 3;

export function locationsOf(sceneOutput: unknown, allShotIds: string[] = []): Location[] {
  const sc = sceneOutput as any;
  if (!sc || typeof sc !== "object") return [];
  if (Array.isArray(sc.locations) && sc.locations.length) return sc.locations.filter((l: any) => l && l.id);
  if (sc.location) return [{ id: "l1", name: String(sc.location).slice(0, 80), description: String(sc.location), shots: allShotIds }];
  return [];
}

/** The location a shot happens in; falls back to the first location. */
export function locationOfShot(sceneOutput: unknown, shotId: string, allShotIds: string[] = []): Location | undefined {
  const locs = locationsOf(sceneOutput, allShotIds);
  return locs.find((l) => Array.isArray(l.shots) && l.shots.includes(shotId)) ?? locs[0];
}
