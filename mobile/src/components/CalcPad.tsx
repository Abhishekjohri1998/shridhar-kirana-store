import { useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { calcShown, calcTerm, money, type MsgKey } from '@shridhar/shared';
import { C, R } from '../theme';

/**
 * Calculator billing (build 102): the shop's old "Sales" app, on the bill screen. A price, then +,
 * puts one item on the bill; 2×3 is 2 each, 3 of them. The big number is the bill so far, with
 * what is being typed. C takes back a digit, or on an empty box brings back the last item to change.
 */
export function CalcPad({
  terms, total, onAdd, onUndo, t,
}: {
  /** The items this keypad put on the bill, as typed. */
  terms: string[];
  total: number;
  /** Puts one term on the bill; false when it is not a price. */
  onAdd: (term: string) => boolean;
  /** Takes the last item back off the bill and hands back its term, or null. */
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
    if (onAdd(now)) {
      setEntry('');
      setBad(false);
    } else {
      setBad(true);
    }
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
      // Two signs in a row: the second replaces the first; a sign never starts an item.
      if (/^[x÷%\-]$/.test(ch)) return e === '' ? e : op ? e.slice(0, -1) + ch : e + ch;
      if (ch === '.' && /(^|[x÷\-])[\d]*\.[\d]*$/.test(e)) return e;
      return e + ch;
    });
  };

  const rows: string[][] = [
    ['AC', 'C', '%', '÷'],
    ['7', '8', '9', '×'],
    ['4', '5', '6', '−'],
    ['1', '2', '3', '+'],
    ['0', '00', '.', '='],
  ];
  return (
    <View style={styles.pad} accessibilityLabel={t('calc.bill')}>
      <View style={[styles.screen, bad && styles.screenBad]}>
        <Text style={styles.sum} numberOfLines={2}>{calcShown(terms, entry) || t('calc.billHint')}</Text>
        <Text style={styles.total} numberOfLines={1} adjustsFontSizeToFit>{money(shownTotal)}</Text>
        {bad ? <Text style={styles.badText}>{t('calc.bad')}</Text> : null}
      </View>
      {rows.map((row, r) => (
        <View key={r} style={styles.row}>
          {row.map((k) => (
            <Pressable
              key={k}
              onPress={() => press(k)}
              style={({ pressed }) => [
                styles.key,
                (k === 'AC' || k === 'C') && styles.keyClear,
                ['%', '÷', '×', '−'].includes(k) && styles.keyOp,
                (k === '+' || k === '=') && styles.keyAdd,
                pressed && styles.keyDown,
              ]}
              accessibilityRole="button"
              accessibilityLabel={k}
            >
              <Text style={[styles.keyText, (k === '+' || k === '=') && styles.keyAddText]}>{k}</Text>
            </Pressable>
          ))}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  pad: { backgroundColor: C.card, borderTopWidth: 1, borderColor: C.lineStrong, padding: 8, gap: 6 },
  screen: { backgroundColor: C.bg, borderRadius: R.sm, borderWidth: 1, borderColor: C.line, paddingHorizontal: 12, paddingVertical: 6 },
  screenBad: { borderColor: '#e9a8a0', backgroundColor: '#fdeceb' },
  sum: { color: C.soft, fontSize: 17, textAlign: 'right' },
  total: { color: C.ink, fontSize: 40, fontWeight: '800', textAlign: 'right' },
  badText: { color: C.danger, fontWeight: '700', textAlign: 'right' },
  row: { flexDirection: 'row', gap: 6 },
  key: {
    flex: 1, minHeight: 54, borderRadius: R.sm, backgroundColor: C.ink, alignItems: 'center', justifyContent: 'center',
  },
  keyClear: { backgroundColor: '#b86b7a' },
  keyOp: { backgroundColor: '#2b2b2b' },
  keyAdd: { backgroundColor: C.accent },
  keyDown: { opacity: 0.7 },
  keyText: { color: '#fff', fontSize: 26, fontWeight: '700' },
  keyAddText: { fontSize: 30 },
});
