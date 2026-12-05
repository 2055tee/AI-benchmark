export interface BudgetOptions {
  /** hard cap for this run (USD) */
  runCapUsd: number;
  /** real (non-mock) money already spent this month */
  monthlySpentUsd?: number;
  monthlyBudgetUsd?: number;
  /** is the run spending real money? monthly cap only applies to real spend */
  real?: boolean;
}

/**
 * Hard spend cap. `allow()` RESERVES the estimate so that nodes running in parallel cannot
 * collectively overshoot the cap; `record()` releases the reservation and books the real cost.
 */
export class BudgetGuard {
  spent = 0;
  reserved = 0;
  aborted = false;
  reason = "";
  constructor(private o: BudgetOptions, startingSpend = 0) {
    this.spent = startingSpend;
  }

  get cap(): number {
    const monthlyLeft =
      this.o.real && this.o.monthlyBudgetUsd !== undefined
        ? Math.max(0, this.o.monthlyBudgetUsd - (this.o.monthlySpentUsd ?? 0))
        : Infinity;
    return Math.min(this.o.runCapUsd, monthlyLeft);
  }

  /** Call before starting work. Reserves the estimate; returns false (and trips the guard) if it would bust the cap. */
  allow(estimateUsd: number): boolean {
    if (this.aborted) return false;
    const projected = this.spent + this.reserved + estimateUsd;
    if (projected > this.cap + 1e-9) {
      this.trip(`estimated spend $${projected.toFixed(3)} would exceed the $${this.cap.toFixed(2)} cap`);
      return false;
    }
    this.reserved += estimateUsd;
    return true;
  }

  /** Release a reservation without spending (failed / cancelled work). */
  release(reservedUsd: number): void {
    this.reserved = Math.max(0, this.reserved - reservedUsd);
  }

  /** Book actual spend. Pass the reservation made by allow() so it is released. */
  record(costUsd: number, reservedUsd = 0): void {
    this.release(reservedUsd);
    this.spent += costUsd;
    if (this.spent > this.cap + 1e-9) this.trip(`spend $${this.spent.toFixed(3)} exceeded the $${this.cap.toFixed(2)} cap`);
  }

  private trip(reason: string) {
    this.aborted = true;
    this.reason = `Budget guard: ${reason}`;
  }
}
