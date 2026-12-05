/**
 * Spend tracking for one run. There is NO cap any more (removed 2026-12-05 at the owner's request): `allow()`
 * always says yes and no run is ever stopped for its cost. What stays is the bookkeeping: `spent` is the real
 * money booked so far (it is written to the run as `spendUsd` and shown in the app), and `reserved` is the
 * estimate of the calls in flight. The plan screens and `run.estimate` still show what a run is expected to cost,
 * and the monthly budget in Settings is a number to compare against, not a limit.
 *
 * `aborted` and `reason` remain (always false and empty) so the runners' existing checks keep compiling.
 */
export class BudgetGuard {
  spent = 0;
  reserved = 0;
  readonly aborted = false;
  readonly reason = "";
  constructor(startingSpend = 0) {
    this.spent = startingSpend;
  }

  /** Call before starting work. Books the estimate as in flight; always allowed. */
  allow(estimateUsd: number): boolean {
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
  }
}
