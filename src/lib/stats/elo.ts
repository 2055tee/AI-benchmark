export type VoteResult = "a" | "b" | "tie" | "both_bad" | "skip";

export interface AbVote {
  entityA: string;
  entityB: string;
  result: VoteResult;
}

export interface Rating {
  entity: string;
  elo: number;
  wins: number;
  losses: number;
  ties: number;
  bothBad: number;
  /** non-skipped votes involving this entity */
  votes: number;
  /** (wins + 0.5 * ties) / (wins + losses + ties); null when there is no decisive data */
  winRate: number | null;
  lowData: boolean;
}

export const ELO_START = 1500;
export const ELO_K = 32;
export const LOW_DATA_THRESHOLD = 5;

export function expectedScore(ra: number, rb: number): number {
  return 1 / (1 + 10 ** ((rb - ra) / 400));
}

/** One Elo update. Returns new ratings for A and B. */
export function eloUpdate(ra: number, rb: number, scoreA: number, k = ELO_K): [number, number] {
  const ea = expectedScore(ra, rb);
  return [ra + k * (scoreA - ea), rb + k * (1 - scoreA - (1 - ea))];
}

/**
 * Human-vote ratings. Skipped votes are ignored everywhere. "Both bad" votes are counted
 * (shown as their own column and in the vote count) but do not move Elo or win rate.
 */
export function computeRatings(votes: AbVote[], entities: string[] = []): Rating[] {
  const map = new Map<string, Rating>();
  const get = (e: string): Rating => {
    let r = map.get(e);
    if (!r) {
      r = { entity: e, elo: ELO_START, wins: 0, losses: 0, ties: 0, bothBad: 0, votes: 0, winRate: null, lowData: true };
      map.set(e, r);
    }
    return r;
  };
  entities.forEach(get);

  for (const v of votes) {
    if (v.result === "skip") continue;
    if (v.entityA === v.entityB) continue; // same entity on both sides carries no information
    const a = get(v.entityA);
    const b = get(v.entityB);
    a.votes++;
    b.votes++;
    if (v.result === "both_bad") {
      a.bothBad++;
      b.bothBad++;
      continue;
    }
    const scoreA = v.result === "a" ? 1 : v.result === "b" ? 0 : 0.5;
    [a.elo, b.elo] = eloUpdate(a.elo, b.elo, scoreA);
    if (v.result === "a") {
      a.wins++;
      b.losses++;
    } else if (v.result === "b") {
      b.wins++;
      a.losses++;
    } else {
      a.ties++;
      b.ties++;
    }
  }

  for (const r of map.values()) {
    const decisive = r.wins + r.losses + r.ties;
    r.winRate = decisive > 0 ? (r.wins + 0.5 * r.ties) / decisive : null;
    r.lowData = r.votes < LOW_DATA_THRESHOLD;
  }
  return [...map.values()].sort((x, y) => y.elo - x.elo);
}
