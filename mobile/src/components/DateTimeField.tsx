import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { localInput, parseDayInput, type MsgKey } from '@shridhar/shared';
import { C, R, SP, TYPE } from '../theme';

/*
 * A date and time picked by touch (build 105): a month calendar and a clock of hour and minute
 * keys, opened in place under the box -- it sits inside dialogs, and this app cannot open a Modal
 * inside a Modal. No package: a native picker would be a new APK dependency for one box.
 *
 * `value` is anything parseDayInput reads; changes come back as localInput text
 * ("2026-12-01 18:30"), which every caller already parses.
 */

type Translate = (key: MsgKey, vars?: Record<string, string | number>) => string;

const HOURS = [12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const MINUTES = [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55];
const p2 = (n: number) => String(n).padStart(2, '0');

function dateOf(value: string): Date {
  const iso = parseDayInput(value);
  return iso ? new Date(iso) : new Date();
}

/** "Tue 1 Dec 2026, 6:30 pm" in the app's language. */
export function whenLabel(d: Date, t: Translate): string {
  const days = t('dt.weekdays').split(' ');
  const months = t('dt.months').split(' ');
  const h = d.getHours() % 12 === 0 ? 12 : d.getHours() % 12;
  return (days[d.getDay()] ?? '') + ' ' + d.getDate() + ' ' + (months[d.getMonth()] ?? '') + ' ' + d.getFullYear()
    + ', ' + h + ':' + p2(d.getMinutes()) + ' ' + (d.getHours() < 12 ? t('dt.am') : t('dt.pm'));
}

export function DateTimeField({
  label, value, onChange, t, allowFuture = false,
}: {
  label: string;
  value: string;
  onChange: (text: string) => void;
  t: Translate;
  /** Days after today can be picked (they cannot by default: money is not paid tomorrow). */
  allowFuture?: boolean;
}) {
  const at = dateOf(value);
  const [open, setOpen] = useState(false);
  // The month on show, apart from the date picked, so paging months does not move the date.
  const [month, setMonth] = useState(() => new Date(at.getFullYear(), at.getMonth(), 1));
  const today = new Date();
  const months = t('dt.months').split(' ');
  const days = t('dt.weekdays').split(' ');

  const put = (d: Date) => onChange(localInput(d));
  const pickDay = (day: number) => {
    const d = new Date(at);
    d.setFullYear(month.getFullYear(), month.getMonth(), day);
    put(d);
  };
  const pickHour = (h12: number) => {
    const d = new Date(at);
    d.setHours((h12 % 12) + (at.getHours() >= 12 ? 12 : 0));
    put(d);
  };
  const pickMinute = (m: number) => {
    const d = new Date(at);
    d.setMinutes(m);
    put(d);
  };
  const pickHalf = (pm: boolean) => {
    const d = new Date(at);
    d.setHours((at.getHours() % 12) + (pm ? 12 : 0));
    put(d);
  };
  const toggle = () => {
    if (!open) setMonth(new Date(at.getFullYear(), at.getMonth(), 1));
    setOpen(!open);
  };

  const first = month.getDay();
  const inMonth = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  const cells: (number | null)[] = [];
  for (let i = 0; i < first; i += 1) cells.push(null);
  for (let d = 1; d <= inMonth; d += 1) cells.push(d);
  while (cells.length % 7 !== 0) cells.push(null);
  const weeks: (number | null)[][] = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
  const endOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1).getTime();
  const nextMonthStart = new Date(month.getFullYear(), month.getMonth() + 1, 1).getTime();
  const h12 = at.getHours() % 12 === 0 ? 12 : at.getHours() % 12;
  const pm = at.getHours() >= 12;

  return (
    <View style={styles.field}>
      {label ? <Text style={styles.label}>{label}</Text> : null}
      <Pressable style={[styles.box, open ? styles.boxOpen : null]} onPress={toggle} accessibilityRole="button">
        <Text style={styles.boxText}>📅 {whenLabel(at, t)}</Text>
        <Text style={styles.boxSide}>{open ? t('dt.done') : t('dt.change')}</Text>
      </Pressable>
      {open ? (
        <View style={styles.panel}>
          <View style={styles.calendar}>
            <View style={styles.monthRow}>
              <Pressable style={styles.step} onPress={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}>
                <Text style={styles.stepText}>‹</Text>
              </Pressable>
              <Text style={styles.monthText}>{(months[month.getMonth()] ?? '') + ' ' + month.getFullYear()}</Text>
              <Pressable
                style={[styles.step, !allowFuture && nextMonthStart >= endOfToday ? styles.off : null]}
                disabled={!allowFuture && nextMonthStart >= endOfToday}
                onPress={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}
              >
                <Text style={styles.stepText}>›</Text>
              </Pressable>
            </View>
            <View style={styles.week}>
              {days.map((d, i) => <Text key={i} style={styles.dayName}>{d}</Text>)}
            </View>
            {weeks.map((w, wi) => (
              <View key={wi} style={styles.week}>
                {w.map((d, i) => {
                  if (d == null) return <View key={i} style={styles.day} />;
                  const time = new Date(month.getFullYear(), month.getMonth(), d).getTime();
                  const future = !allowFuture && time >= endOfToday;
                  const picked = at.getFullYear() === month.getFullYear() && at.getMonth() === month.getMonth() && at.getDate() === d;
                  const isToday = today.getFullYear() === month.getFullYear() && today.getMonth() === month.getMonth() && today.getDate() === d;
                  return (
                    <Pressable
                      key={i}
                      style={[styles.day, isToday ? styles.today : null, picked ? styles.picked : null, future ? styles.off : null]}
                      disabled={future}
                      onPress={() => pickDay(d)}
                    >
                      <Text style={[styles.dayText, picked ? styles.pickedText : null]}>{d}</Text>
                    </Pressable>
                  );
                })}
              </View>
            ))}
          </View>

          <View style={styles.clock}>
            <Text style={styles.clockNow}>{h12}:{p2(at.getMinutes())} {pm ? t('dt.pm') : t('dt.am')}</Text>
            <Text style={styles.small}>{t('dt.hour')}</Text>
            <View style={styles.keys}>
              {HOURS.map((h) => (
                <Pressable key={h} style={[styles.key, h === h12 ? styles.picked : null]} onPress={() => pickHour(h)}>
                  <Text style={[styles.keyText, h === h12 ? styles.pickedText : null]}>{h}</Text>
                </Pressable>
              ))}
            </View>
            <Text style={styles.small}>{t('dt.minute')}</Text>
            <View style={styles.keys}>
              {MINUTES.map((m) => (
                <Pressable key={m} style={[styles.key, m === at.getMinutes() ? styles.picked : null]} onPress={() => pickMinute(m)}>
                  <Text style={[styles.keyText, m === at.getMinutes() ? styles.pickedText : null]}>{p2(m)}</Text>
                </Pressable>
              ))}
            </View>
            <View style={styles.halves}>
              <Pressable style={[styles.half, !pm ? styles.picked : null]} onPress={() => pickHalf(false)}>
                <Text style={[styles.keyText, !pm ? styles.pickedText : null]}>{t('dt.am')}</Text>
              </Pressable>
              <Pressable style={[styles.half, pm ? styles.picked : null]} onPress={() => pickHalf(true)}>
                <Text style={[styles.keyText, pm ? styles.pickedText : null]}>{t('dt.pm')}</Text>
              </Pressable>
              <Pressable style={styles.half} onPress={() => { const now = new Date(); setMonth(new Date(now.getFullYear(), now.getMonth(), 1)); put(now); }}>
                <Text style={styles.keyText}>{t('dt.now')}</Text>
              </Pressable>
            </View>
          </View>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  field: { marginBottom: SP.md },
  label: { ...TYPE.label, marginBottom: 5 },
  box: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8,
    backgroundColor: C.card, borderWidth: 1, borderColor: C.lineStrong, borderRadius: R.sm,
    paddingHorizontal: 13, paddingVertical: 12,
  },
  boxOpen: { borderColor: C.accent },
  boxText: { fontSize: 17, color: C.ink, flexShrink: 1 },
  boxSide: { fontSize: 14, fontWeight: '700', color: C.accent },
  panel: {
    flexDirection: 'row', flexWrap: 'wrap', gap: SP.lg, marginTop: 8, padding: SP.md,
    borderWidth: 1, borderColor: C.line, borderRadius: R.sm, backgroundColor: C.paper,
  },
  calendar: { minWidth: 280, flexGrow: 1, flexBasis: 280 },
  monthRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 },
  monthText: { fontSize: 16, fontWeight: '800', color: C.ink },
  step: { width: 40, height: 36, alignItems: 'center', justifyContent: 'center', borderRadius: R.sm, backgroundColor: C.well },
  stepText: { fontSize: 22, fontWeight: '700', color: C.ink },
  week: { flexDirection: 'row' },
  dayName: { flex: 1, textAlign: 'center', fontSize: 11, fontWeight: '700', color: C.soft, paddingVertical: 4 },
  day: { flex: 1, height: 38, margin: 1, alignItems: 'center', justifyContent: 'center', borderRadius: R.sm },
  dayText: { fontSize: 15, color: C.ink },
  today: { borderWidth: 1, borderColor: C.accentEdge },
  picked: { backgroundColor: C.accent },
  pickedText: { color: C.accentInk, fontWeight: '800' },
  off: { opacity: 0.3 },
  clock: { minWidth: 240, flexGrow: 1, flexBasis: 240 },
  clockNow: { fontSize: 26, fontWeight: '800', color: C.ink, marginBottom: 4 },
  small: { fontSize: 12, color: C.soft, marginTop: 6, marginBottom: 4 },
  keys: { flexDirection: 'row', flexWrap: 'wrap', gap: 4 },
  key: {
    width: '15%', minWidth: 40, height: 36, alignItems: 'center', justifyContent: 'center',
    borderRadius: R.sm, backgroundColor: C.well,
  },
  keyText: { fontSize: 15, fontWeight: '700', color: C.ink },
  halves: { flexDirection: 'row', gap: 6, marginTop: 10 },
  half: { flex: 1, height: 38, alignItems: 'center', justifyContent: 'center', borderRadius: R.sm, backgroundColor: C.well },
});
