import { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { calcShown, money, type MsgKey } from '@shridhar/shared';
import { C, R } from '../theme';

/** The print key's name among the keys; drawn as 🖨 with "Print" under it. */
const PRINT = 'print';

/**
 * Calculator billing (build 102): the shop's old "Sales" app, on the bill screen. A price, then +,
 * puts one item on the bill; 2×3 is 2 each, 3 of them. The big number is the bill so far, with
 * what is being typed. C takes back a digit, or on an empty box brings back the last item to change.
 *
 * Laid out as the shop drew it (build 103): AC C ÷ 🖨 / 7 8 9 − / 4 5 6 × / 1 2 3 and 0 = . with a
 * tall + beside the last two rows. 🖨 puts what is typed on the bill, then saves and prints it.
 * The item being typed shows on its bill line from the first key: 56 in the rate box, and 56×3
 * puts 3 in the quantity box. The keys sit in a block about 60% of the width, as drawn (build 104).
 */
export function CalcPad({
  terms, total, onAdd, onUndo, onType, onLeave, onPrint, onClearAll, printing, t,
}: {
  /** The items this keypad put on the bill, as typed. */
  terms: string[];
  total: number;
  /** Puts one term on the bill; false when it is not a price. */
  onAdd: (term: string) => boolean;
  /** Takes the last item back off the bill and hands back its term, or null. */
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
    if (onAdd(now)) {
      setEntry('');
      setBad(false);
      return true;
    }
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
      // Two signs in a row: the second replaces the first; a sign never starts an item.
      if (/^[x÷%\-]$/.test(ch)) return e === '' ? e : op ? e.slice(0, -1) + ch : e + ch;
      if (ch === '.' && /(^|[x÷\-])[\d]*\.[\d]*$/.test(e)) return e;
      return e + ch;
    });
  };

  const top: string[][] = [
    ['AC', 'C', '÷', PRINT],
    ['7', '8', '9', '−'],
    ['4', '5', '6', '×'],
  ];
  const bottom: string[][] = [
    ['1', '2', '3'],
    ['0', '=', '.'],
  ];
  const key = (k: string, tall = false) => (
    <Pressable
      key={k}
      onPress={() => press(k)}
      disabled={k === PRINT && printing}
      style={({ pressed }) => [
        styles.key,
        (k === 'AC' || k === 'C') && styles.keyClear,
        ['÷', '×', '−'].includes(k) && styles.keyOp,
        (k === '+' || k === '=') && styles.keyAdd,
        k === PRINT && styles.keyPrint,
        tall && styles.keyTall,
        (pressed || (k === PRINT && printing)) && styles.keyDown,
      ]}
      accessibilityRole="button"
      accessibilityLabel={k === PRINT ? t('calc.print') : k}
    >
      {k === PRINT ? (
        <>
          <Text style={styles.printIcon}>{printing ? '…' : '🖨'}</Text>
          <Text style={styles.printText}>{t('calc.print')}</Text>
        </>
      ) : (
        <Text style={[styles.keyText, (k === '+' || k === '=') && styles.keyAddText]}>{k}</Text>
      )}
    </Pressable>
  );
  return (
    <View style={styles.pad} accessibilityLabel={t('calc.bill')}>
      <View style={[styles.screen, bad && styles.screenBad]}>
        <Text style={styles.sum} numberOfLines={2}>{calcShown(terms, entry) || t('calc.billHint')}</Text>
        <Text style={styles.total} numberOfLines={1} adjustsFontSizeToFit>{money(shownTotal)}</Text>
        {bad ? <Text style={styles.badText}>{t('calc.bad')}</Text> : null}
      </View>
      <View style={styles.keys}>
        {top.map((row, r) => (
          <View key={r} style={styles.row}>{row.map((k) => key(k))}</View>
        ))}
        {/* The last two rows, with + standing the height of both beside them. */}
        <View style={styles.row}>
          <View style={styles.bottomLeft}>
            {bottom.map((row, r) => (
              <View key={r} style={styles.row}>{row.map((k) => key(k))}</View>
            ))}
          </View>
          {key('+', true)}
        </View>
      </View>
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
  // As the shop drew it: the keys in a narrower block in the middle, not across the whole screen.
  keys: { width: '60%', minWidth: 300, maxWidth: '100%', alignSelf: 'center', gap: 6 },
  row: { flexDirection: 'row', gap: 6 },
  bottomLeft: { flex: 3, gap: 6 },
  key: {
    flex: 1, minHeight: 54, borderRadius: R.sm, backgroundColor: C.ink, alignItems: 'center', justifyContent: 'center',
  },
  keyClear: { backgroundColor: '#b86b7a' },
  keyOp: { backgroundColor: '#2b2b2b' },
  keyAdd: { backgroundColor: C.accent },
  keyPrint: { backgroundColor: '#2f5f8a' },
  keyTall: { alignSelf: 'stretch' },
  keyDown: { opacity: 0.7 },
  keyText: { color: '#fff', fontSize: 26, fontWeight: '700' },
  keyAddText: { fontSize: 30 },
  printIcon: { color: '#fff', fontSize: 22, lineHeight: 26 },
  printText: { color: '#fff', fontSize: 13, fontWeight: '700' },
});
