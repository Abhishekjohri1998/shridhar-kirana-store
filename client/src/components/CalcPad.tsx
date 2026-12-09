import { useRef, useState, type KeyboardEvent } from 'react';
import { calcShown, calcTerm, money, type MsgKey } from '@shridhar/shared';

/**
 * Calculator billing (build 102), as on the tablet: a price, then +, puts one item on the bill;
 * 2×3 (or 2*3) is 2 each, 3 of them. The counter PC's keyboard works too: digits, + Enter, * x /,
 * Backspace (on an empty box: the last item back), Escape to clear.
 */
export function CalcPad({
  terms, total, onAdd, onUndo, t,
}: {
  terms: string[];
  total: number;
  onAdd: (term: string) => boolean;
  onUndo: () => string | null;
  t: (key: MsgKey, vars?: Record<string, string | number>) => string;
}) {
  const [entry, setEntryState] = useState('');
  // The newest entry, for a + pressed before the screen has caught up with the keys before it.
  const latest = useRef('');
  const setEntry = (next: string | ((e: string) => string)) => {
    const v = typeof next === 'function' ? next(latest.current) : next;
    latest.current = v;
    setEntryState(v);
  };
  const [bad, setBad] = useState(false);
  const now = calcTerm(entry);
  const shownTotal = total + (now ? now.rate * now.qty : 0);

  const commit = () => {
    const now = latest.current;
    if (!now.trim()) return;
    if (onAdd(now)) { setEntry(''); setBad(false); } else setBad(true);
  };
  const press = (k: string) => {
    setBad(false);
    if (k === '+' || k === '=') { commit(); return; }
    if (k === 'AC') { setEntry(''); return; }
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
    const map: Record<string, string> = { '*': '×', x: '×', X: '×', '/': '÷', '-': '−', Enter: '+', '=': '=', Backspace: 'C', Escape: 'AC' };
    const key = map[k] ?? (/^[0-9.%+]$/.test(k) ? k : null);
    if (!key) return;
    e.preventDefault();
    press(key);
  };

  const rows: string[][] = [
    ['AC', 'C', '%', '÷'],
    ['7', '8', '9', '×'],
    ['4', '5', '6', '−'],
    ['1', '2', '3', '+'],
    ['0', '00', '.', '='],
  ];
  return (
    <div className="calc-pad" tabIndex={0} onKeyDown={onKey} aria-label={t('calc.bill')}>
      <div className={'calc-pad-screen' + (bad ? ' bad' : '')}>
        <div className="calc-pad-sum">{calcShown(terms, entry) || t('calc.billHint')}</div>
        <div className="calc-pad-total">{money(shownTotal)}</div>
        {bad ? <div className="calc-pad-bad">{t('calc.bad')}</div> : null}
      </div>
      <div className="calc-pad-keys">
        {rows.flat().map((k) => (
          <button
            key={k}
            type="button"
            className={'calc-pad-key' + (k === 'AC' || k === 'C' ? ' clear' : ['%', '÷', '×', '−'].includes(k) ? ' op' : k === '+' || k === '=' ? ' add' : '')}
            onClick={() => press(k)}
          >
            {k}
          </button>
        ))}
      </div>
    </div>
  );
}
