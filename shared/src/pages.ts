/*
 * Long lists a page at a time (build 118, the shop's asking: "add pagination everywhere as data is
 * coming very slow"). The server hands over PAGE_SIZE rows and the next PAGE_SIZE after them; what
 * is on screen is drawn a few rows at a time.
 */

/** How many bills, payments or quotations are asked for at a time. */
export const PAGE_SIZE = 50;
/** How many rows a list draws at first, and adds each time it is scrolled to its end. */
export const ROWS_STEP = 20;

/**
 * One list made of the newest rows and older ones, each row once: the first copy wins, which is the
 * one from the freshest read. Rows keep the order they came in.
 */
export function joinPages<T>(keyOf: (row: T) => string | number, ...pages: readonly (readonly T[])[]): T[] {
  const seen = new Set<string | number>();
  const out: T[] = [];
  for (const page of pages) {
    for (const row of page) {
      const k = keyOf(row);
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(row);
    }
  }
  return out;
}

/**
 * How far back lists shown as one (bills and payments) are all loaded: the latest of the oldest
 * rows of those with more to come. '' when every list is whole. Rows older than this wait, or a
 * month of payments would stand alone below the last bill loaded.
 */
export function loadedFrom(lists: readonly { rows: readonly { at: string }[]; more: boolean }[]): string {
  let from = '';
  for (const l of lists) {
    if (!l.more || !l.rows.length) continue;
    const last = l.rows[l.rows.length - 1]!.at;
    if (last > from) from = last;
  }
  return from;
}

/**
 * `have` and enough older pages that nothing after `at` is missing: a balance on a day long past
 * needs every bill and payment since. Stops at a short page, or after `tries`.
 */
export async function backTo<T extends { at: string }>(
  have: readonly T[], at: string, keyOf: (row: T) => string | number, ask: (skip: number) => Promise<T[]>, size = 100, tries = 20,
): Promise<T[]> {
  let all = [...have];
  for (let i = 0; i < tries; i += 1) {
    const last = all[all.length - 1];
    if (!last || all.length < size || last.at < at) return all;
    const page = await ask(all.length);
    const next = joinPages(keyOf, all, page);
    if (next.length === all.length) return all;
    all = next;
    if (page.length < size) return all;
  }
  return all;
}
