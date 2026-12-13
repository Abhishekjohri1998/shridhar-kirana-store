import { StyleSheet, Text, View } from 'react-native';
import { GIVEN_MARK, INK_GUTTER, INK_STROKE_DOTS, RASTER, type ReceiptDoc } from '@shridhar/shared';
import Svg, { Path } from 'react-native-svg';
import { InkView } from './InkView';
import { C } from '../theme';

/**
 * The receipt as it will print, from the same document the printer gets.
 *
 * Sizes in the document are printer dots, so one scale factor converts the whole thing -- which is
 * what keeps the preview honest about what comes out of the paper, on either roll width.
 */
export function ReceiptView({ doc, width = 300 }: { doc: ReceiptDoc; width?: number }) {
  const dot = width / doc.width;
  const px = (n: number) => Math.round(n * dot * 100) / 100;

  return (
    <View style={[styles.paper, { width }]}>
      {doc.rows.map((row, i) => {
        if (row.t === 'space') return <View key={i} style={{ height: px(row.h) }} />;
        if (row.t === 'sep') return <View key={i} style={styles.sep} />;
        if (row.t === 'qr') {
          const n = row.bits.length;
          let d = '';
          row.bits.forEach((bits, r) => {
            for (let c = 0; c < bits.length; c++) if (bits[c] === '1') d += 'M' + c + ' ' + r + 'h1v1h-1z';
          });
          if (row.side && row.side.length) {
            // A label: the code at the left, the words beside it.
            return (
              <View key={i} style={{ flexDirection: 'row', alignItems: 'center', gap: px(8), padding: px(row.quiet * row.dot) }}>
                <Svg width={px(n * row.dot)} height={px(n * row.dot)} viewBox={'0 0 ' + n + ' ' + n}>
                  <Path d={d} fill="#000" />
                </Svg>
                <View style={{ flex: 1 }}>
                  {row.side.map((s, k) => (
                    <Text key={k} style={[styles.text, { fontSize: px(s.size), lineHeight: px(s.size) * 1.5, fontWeight: s.bold ? '700' : '400' }]}>{s.text}</Text>
                  ))}
                </View>
              </View>
            );
          }
          return (
            <View key={i} style={{ alignItems: 'center', paddingVertical: px(row.quiet * row.dot) }}>
              <Svg width={px(n * row.dot)} height={px(n * row.dot)} viewBox={'0 0 ' + n + ' ' + n}>
                <Path d={d} fill="#000" />
              </Svg>
            </View>
          );
        }
        if (row.t === 'bars') {
          let d = '';
          for (let c = 0; c < row.modules.length; c++) if (row.modules[c] === '1') d += 'M' + c + ' 0h1v1h-1z';
          return (
            <View key={i} style={{ alignItems: 'center' }}>
              <Svg width={px(row.modules.length * row.module)} height={px(row.h)} viewBox={'0 0 ' + row.modules.length + ' 1'} preserveAspectRatio="none">
                <Path d={d} fill="#000" />
              </Svg>
            </View>
          );
        }

        if (row.t === 'center') {
          const size = px(row.size ?? 22);
          return (
            <Text
              key={i}
              style={[styles.text, { fontSize: size, lineHeight: size * 1.5, textAlign: 'center', fontWeight: row.bold ? '700' : '400' }]}
            >
              {row.text}
            </Text>
          );
        }

        if (row.t === 'kv') {
          const size = px(row.size ?? 22);
          const st = { fontSize: size, lineHeight: size * 1.5, fontWeight: row.bold ? ('700' as const) : ('400' as const) };
          return (
            <View key={i} style={styles.kv}>
              <Text style={[styles.text, st]}>{row.left}</Text>
              <Text style={[styles.text, st]}>{row.right}</Text>
            </View>
          );
        }

        const size = px(RASTER.itemSize);
        const st = { fontSize: size, lineHeight: size * 1.5 };
        return (
          // The number and the price sit level with the middle of a hand-written row, the way
          // INK_TEXT_DY puts them on the paper.
          <View key={i} style={[styles.item, row.t === 'ink' ? styles.itemInk : null]}>
            <Text style={[styles.text, st, { width: px(RASTER.qtyCol) }]}>{row.no}</Text>
            <View style={[styles.middle, { paddingLeft: px(INK_GUTTER) }]}>
              {row.t === 'ink' ? (
                <>
                {/* A typed row carries its tick inside the name; handwriting has none to put it
                    in, so it is drawn beside the writing. In a row of its own: the cell is a
                    column, so as plain siblings the tick stacked above the writing. */}
                <View style={styles.inkLine}>
                  {row.given ? <Text style={[styles.text, st]}>{GIVEN_MARK}</Text> : null}
                  {!row.given && row.markSlot ? <Text style={[styles.text, st, { opacity: 0 }]}>{GIVEN_MARK}</Text> : null}
                  <InkView
                    ink={row.ink}
                    scale={row.scale}
                    originY={row.originY}
                    dot={dot}
                    strokeDots={INK_STROKE_DOTS}
                  />
                </View>
                </>
              ) : (
                <Text style={[styles.text, st, row.indent ? { paddingLeft: px(row.indent) } : null]}>
                  {row.name}
                </Text>
              )}
              {row.note ? (
                <Text style={[styles.text, { fontSize: px(18), lineHeight: px(18) * 1.5, color: '#555' }]}>
                  {row.note}
                </Text>
              ) : null}
            </View>
            <Text style={[styles.text, st]}>{row.amount}</Text>
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  paper: {
    backgroundColor: C.paper,
    paddingHorizontal: 4,
    paddingVertical: 10,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: C.line,
    alignSelf: 'center',
  },
  text: { color: '#000' },
  kv: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' },
  item: { flexDirection: 'row', alignItems: 'flex-start', marginBottom: 3 },
  middle: { flex: 1, paddingRight: 8 },
  /* The writing fills the row; the tick sits level with its middle, as INK_TEXT_DY places it on
     the paper. */
  inkLine: { flexDirection: 'row', alignItems: 'center' },
  itemInk: { alignItems: 'center' },
  sep: { borderBottomWidth: 1, borderStyle: 'dashed', borderColor: '#8a8a8a', marginVertical: 5 },
});
