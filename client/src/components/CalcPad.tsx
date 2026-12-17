import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { calcShown, money, type MsgKey } from '@shridhar/shared';

/** The print key's name among the keys; drawn as 🖨 with "Print" under it. */
const PRINT = 'print';

/**
 * Calculator billing (build 102), as on the tablet: a price, then +, puts one item on the bill;
 * 2×3 (or 2*3) is 2 each, 3 of them. The counter PC's keyboard works too: digits, + Enter, * x /,
 * Backspace (on an empty box: the last item back), Escape to clear, P to print.
 *
 * Laid out as the shop drew it (build 103): AC C ÷ 🖨 / 7 8 9 − / 4 5 6 × / 1 2 3 and 0 = . with a
 * tall + beside the last two rows. 🖨 puts what is typed on the bill, then saves and prints it.
 * The item being typed shows on its bill line from the first key: 56 in the rate box, and 56×3
 * puts 3 in the quantity box. The keys sit in a block about 60% of the width, as drawn (build 104).
 */
export function CalcPad({
  terms, total, onAdd, onUndo, onType, onLeave, onPrint, onClearAll, printing, t,
}: {
  terms: string[];
  total: number;
  onAdd: (term: string) => boolean;
  onUndo: () => string | null;
  /** Every change to the box: the bill shows the item being typed on its line as it is typed. */
  onType: (entry: string) => void;
  /** The keypad going away (another view, switched off): an item half typed stays on the bill. */
  onLeave: () => void;
  /** Saves and prints the bill, once the item just added is on it. */
  onPrint: () => void;
  /** AC (build 111): every item this keypad put on the bill comes off. */
  onClearAll: () => void;
  /** A bill is being saved or printed: the print key waits. */
  printing: boolean;
  t: (key: MsgKey, vars?: Record<string, string | number>) => string;
}) {
  const [entry, setEntryState] = useState('');
  // The newest entry, for a + pressed before the screen has caught up with the keys before it.
  const latest = useRef('');
  const setEntry = (next: string | ((e: string) => string)) => {
    const v = typeof next === 'function' ? next(latest.current) : next;
    if (v === latest.current) return;
    latest.current = v;
    setEntryState(v);
    onType(v);
  };
  // Put away with an item half typed: it stays on the bill (the latest handler, not the first one's).
  const leave = useRef(onLeave);
  leave.current = onLeave;
  useEffect(() => () => leave.current(), []);
  const [bad, setBad] = useState(false);
  // The item being typed is on the bill already (build 103), so the bill's total has it.
  const shownTotal = total;

  /** What is typed, onto the bill. False when it is not a price (and it stays in the box). */
  const commit = (): boolean => {
    const now = latest.current;
    if (!now.trim()) return true;
    if (onAdd(now)) { setEntry(''); setBad(false); return true; }
    setBad(true);
    return false;
  };
  const press = (k: string) => {
    setBad(false);
    if (k === '+' || k === '=') { commit(); return; }
    if (k === PRINT) {
      if (printing) return;
      if (commit()) onPrint();
      return;
    }
    // All clear, as on any calculator: the box, and every item the keypad put on the bill.
    if (k === 'AC') { setEntry(''); onClearAll(); return; }
    if (k === 'C') {
      if (latest.current) { setEntry((e) => e.slice(0, -1)); return; }
      const back = onUndo();
      if (back) setEntry(back);
      return;
    }
    const ch = k === '×' ? 'x' : k === '−' ? '-' : k;
    setEntry((e) => {
      const op = /[x÷%\-]$/.test(e);
      if (/^[x÷%\-]$/.test(ch)) return e === '' ? e : op ? e.slice(0, -1) + ch : e + ch;
      if (ch === '.' && /(^|[x÷\-])[\d]*\.[\d]*$/.test(e)) return e;
      return e + ch;
    });
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const k = e.key;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const map: Record<string, string> = {
      '*': '×', x: '×', X: '×', '/': '÷', '-': '−', Enter: '+', '=': '=', Backspace: 'C', Escape: 'AC', p: PRINT, P: PRINT,
    };
    const key = map[k] ?? (/^[0-9.%+]$/.test(k) ? k : null);
    if (!key) return;
    e.preventDefault();
    press(key);
  };

  // In reading order; the grid puts + across two rows, and 0 = . fill in beside it.
  const keys: string[] = [
    'AC', 'C', '÷', PRINT,
    '7', '8', '9', '−',
    '4', '5', '6', '×',
    '1', '2', '3', '+',
    '0', '=', '.',
  ];
  return (
    <div className="calc-pad" tabIndex={0} onKeyDown={onKey} aria-label={t('calc.bill')}>
      <div className={'calc-pad-screen' + (bad ? ' bad' : '')}>
        <div className="calc-pad-sum">{calcShown(terms, entry) || t('calc.billHint')}</div>
        <div className="calc-pad-total">{money(shownTotal)}</div>
        {bad ? <div className="calc-pad-bad">{t('calc.bad')}</div> : null}
      </div>
      <div className="calc-pad-keys">
        {keys.map((k) => (
          <button
            key={k}
            type="button"
            disabled={k === PRINT && printing}
            aria-label={k === PRINT ? t('calc.print') : undefined}
            className={'calc-pad-key'
              + (k === 'AC' || k === 'C' ? ' clear' : ['÷', '×', '−'].includes(k) ? ' op' : k === '+' || k === '=' ? ' add' : '')
              + (k === '+' ? ' tall' : '')
              + (k === PRINT ? ' print' : '')}
            onClick={() => press(k)}
          >
            {k === PRINT ? (
              <>
                <span className="calc-pad-print-icon">{printing ? '…' : '🖨'}</span>
                <span className="calc-pad-print-text">{t('calc.print')}</span>
              </>
            ) : k}
          </button>
        ))}
      </div>
    </div>
  );
}
