/**
 * Group by gives the shopkeeper time (build 122, the shop's asking). An item used to jump to its
 * category the moment it was picked, before its quantity could be typed. Now it stays where it was
 * put until GROUP_WAIT_MS after it was last touched, and nothing on the bill moves while the
 * cursor is in a quantity, rate or price box. Print and Save do not wait: the paper is grouped.
 */

/** How long an item stays put after it was picked, or its quantity, rate or price last changed. */
export const GROUP_WAIT_MS = 8_000;
/** How long a box with the cursor in it holds the bill still after the last key: it may just have been left there. */
export const GROUP_BOX_MS = 20_000;
/** After leaving a box, long enough to reach the next one. */
export const GROUP_LEFT_MS = 2_000;

export class GroupWait {
  /** The lines waiting to join their groups, by id, and when each was last touched. */
  private readonly lines = new Map<string, number>();
  private boxAt: number | null = null;
  private leftAt: number | null = null;

  /** A line was given its item: it waits from now. */
  pick(id: string, now: number): void { this.lines.set(id, now); }

  /** Its quantity, rate, unit or price changed: a line still waiting waits from now again. */
  touch(id: string, now: number): void {
    if (this.lines.has(id)) this.lines.set(id, now);
    if (this.boxAt != null) this.boxAt = now;
  }

  /** The cursor went into a number box, or left it. */
  box(inside: boolean, now: number): void {
    this.boxAt = inside ? now : null;
    this.leftAt = inside ? null : now;
  }

  has(id: string): boolean { return this.lines.has(id); }
  get any(): boolean { return this.lines.size > 0; }
  clear(): void { this.lines.clear(); }

  /** Which lines may move now, which still wait, and in how many milliseconds to look again (null: nothing waits). */
  turn(now: number): { free: Set<string>; held: Set<string>; again: number | null } {
    const free = new Set<string>();
    let next = Infinity;
    const still = this.boxAt != null ? this.boxAt + GROUP_BOX_MS : this.leftAt != null ? this.leftAt + GROUP_LEFT_MS : 0;
    for (const [id, at] of this.lines) {
      const due = Math.max(at + GROUP_WAIT_MS, still);
      if (due <= now) free.add(id); else next = Math.min(next, due - now);
    }
    for (const id of free) this.lines.delete(id);
    return { free, held: new Set(this.lines.keys()), again: next === Infinity ? null : next };
  }
}
