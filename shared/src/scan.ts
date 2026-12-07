/**
 * Telling a barcode scanner from a person typing.
 *
 * A Bluetooth scanner in its usual mode pairs as a keyboard: it types the code's characters a few
 * milliseconds apart and presses Enter. Nobody types like that. So a run of at least
 * SCAN_MIN_CHARS characters, every one within SCAN_MAX_GAP_MS of the one before and Enter within
 * the same gap of the last, is a scan; anything slower is typing and is left alone.
 *
 * Used the same way by the website (key events in the browser) and the tablet (whose native code
 * keeps the same numbers; plugintest checks they agree).
 */

/** Fewest characters a scan has: EAN-8 is 8, the shop's own labels may be shorter. */
export const SCAN_MIN_CHARS = 6;
/** Longest wait between two of a scanner's keys. A fast typist's best is around 60-80 ms. */
export const SCAN_MAX_GAP_MS = 40;
/** Longest code kept; anything longer is not a product barcode. */
export const SCAN_MAX_CHARS = 32;
/**
 * Build 101: some scanners send each digit up to ~100 ms apart (the shop's sends a code into the
 * price box as typing). A run of digits only may have gaps up to this, if it is at least
 * SCAN_SLOW_MIN_CHARS long and Enter follows as quickly: nobody types eight digits that evenly and
 * presses Enter within a tenth of a second (a person's 120 ms is still typing). Letters keep the strict 40 ms.
 */
export const SCAN_SLOW_GAP_MS = 100;
export const SCAN_SLOW_MIN_CHARS = 8;

/** Whether a run of digits ends in a valid EAN-13, UPC-A (12) or EAN-8 check digit; the longest such tail. */
export function barcodeTail(digits: string): string | null {
  for (const n of [13, 12, 8]) {
    if (digits.length < n) continue;
    const code = digits.slice(-n);
    if (!/^\d+$/.test(code)) continue;
    const body = code.slice(0, -1);
    let sum = 0;
    // Weights 3 and 1 from the right of the body, as EAN and UPC both count.
    for (let i = 0; i < body.length; i++) sum += Number(body[body.length - 1 - i]) * (i % 2 === 0 ? 3 : 1);
    if ((10 - (sum % 10)) % 10 === Number(code[code.length - 1])) return code;
  }
  return null;
}

/**
 * A scan that landed in a number box as typing (an older app, a scanner slower than even the slow
 * rule): the box's text, Enter just pressed, ends in eight or more digits. The barcode is the longest
 * tail with a valid check digit, else the whole digit run; what was in the box before stays. Null when
 * the box holds no such run -- a price is never eight digits.
 */
export function scanInBox(text: string): { code: string; before: string } | null {
  const m = /(\d{8,})$/.exec(text.trim());
  if (!m) return null;
  const run = m[1]!;
  const code = barcodeTail(run) ?? run;
  return { code, before: text.trim().slice(0, text.trim().length - code.length) };
}

/** What a scanned code may contain once read. */
const CODE = /^[0-9A-Za-z-]+$/;

export interface ScanDetector {
  /** A printable character arrived at `at` (milliseconds, any clock that only goes forward). */
  char(c: string, at: number): void;
  /** Enter arrived at `at`: the scanned code, or null when this was a person typing. */
  enter(at: number): string | null;
  /** Any other key (Backspace, an arrow, a shortcut): the run so far is not a scan. */
  reset(): void;
  /** The run so far, as it would be read. */
  pending(): string;
}

export function createScanDetector(opts: { minChars?: number; maxGapMs?: number } = {}): ScanDetector {
  const minChars = opts.minChars ?? SCAN_MIN_CHARS;
  const maxGap = opts.maxGapMs ?? SCAN_MAX_GAP_MS;
  let run = '';
  let last = -Infinity;
  /** Every gap in the run so far within the strict limit. */
  let allFast = true;
  const digits = (s: string) => /^\d+$/.test(s);
  return {
    char(c, at) {
      if (c.length !== 1) {
        run = '';
        last = -Infinity;
        return;
      }
      const gap = at - last;
      // Digits after digits may come slower (SCAN_SLOW_GAP_MS); anything else keeps the strict gap.
      const limit = run && digits(run + c) ? SCAN_SLOW_GAP_MS : maxGap;
      // Too slow after the last one: a new run starts with this character.
      if (gap > limit) run = '';
      if (!run) allFast = true;
      else if (gap > maxGap) allFast = false;
      run += c;
      last = at;
      if (run.length > SCAN_MAX_CHARS) run = run.slice(-SCAN_MAX_CHARS);
    },
    enter(at) {
      const code = run;
      const gap = at - last;
      const fast = allFast && gap <= maxGap && code.length >= minChars && CODE.test(code);
      const slow = digits(code) && gap <= SCAN_SLOW_GAP_MS && code.length >= SCAN_SLOW_MIN_CHARS;
      run = '';
      last = -Infinity;
      return fast || slow ? code : null;
    },
    reset() {
      run = '';
      last = -Infinity;
    },
    pending() {
      return run;
    },
  };
}

/** What the billing server answers for a scanned code. */
export type ScanAnswer<Item> =
  | { kind: 'found'; item: Item }
  /** Stock has no item with that code; it now waits for the admin under "Scanned, not linked". */
  | { kind: 'unknown' }
  /** The link to stock is off or did not answer. */
  | { kind: 'off' };
