import { useEffect, useRef, useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { CameraView, useCameraPermissions, type BarcodeType } from 'expo-camera';
import { unitTone, type MsgKey } from '@shridhar/shared';
import { useScreenShowing } from '../lib/showing';
import { C, R } from '../theme';

/*
 * The tablet's camera as a barcode scanner (build 105), as other billing apps do it: open it, point
 * it at products one after another, close it. Every code goes through the Bill screen's own scan
 * path -- the same as the Bluetooth scanner -- so an item lands on the bill and a customer's QR card
 * puts them on it. The same code is not taken twice within a moment, or one held still would be
 * counted again and again.
 */

const CODES: BarcodeType[] = ['ean13', 'ean8', 'upc_a', 'upc_e', 'code128', 'code39', 'code93', 'itf14', 'codabar', 'qr'];
/** How long the same code is ignored after it was read. */
const SAME_CODE_MS = 2500;

type Translate = (key: MsgKey, vars?: Record<string, string | number>) => string;

export function CameraScan({
  visible: wanted, onCode, onClose, note, onQty, units, unit, onUnit, t,
}: {
  visible: boolean;
  onCode: (code: string) => void;
  onClose: () => void;
  /** What the last code did, from the Bill screen ("Sugar added"); an item names its line and quantity. */
  note: { text: string; bad?: boolean; key?: string; qty?: number } | null;
  /** The quantity of the line just scanned, changed here (build 111). */
  onQty?: (key: string, qty: number) => void;
  /** The scanned line's units and the one it is in now (build 115), to change it here. */
  units?: readonly { code: string; label?: string; labelKn?: string; price: number }[];
  unit?: string;
  onUnit?: (key: string, code: string) => void;
  t: Translate;
}) {
  const visible = useScreenShowing() && wanted;
  /*
   * Build 115: one code at a time. After a read the camera stops reading until Next, so a second
   * packet in the frame while the shopkeeper sets the quantity is not counted as well.
   */
  const [paused, setPaused] = useState(false);
  const [permission, ask] = useCameraPermissions();
  const [light, setLight] = useState(false);
  const last = useRef<{ code: string; at: number } | null>(null);
  // The quantity box as typed; follows the bill whenever a scan or a step changes it.
  const [qtyText, setQtyText] = useState('');
  useEffect(() => { setQtyText(note?.qty != null ? String(note.qty) : ''); }, [note?.key, note?.qty]);
  const setQty = (qty: number) => {
    if (!note?.key || !onQty || !(qty > 0)) return;
    onQty(note.key, Math.round(qty * 1000) / 1000);
  };

  useEffect(() => {
    if (!visible) { setLight(false); return; }
    setPaused(false);
    last.current = null;
    if (permission && !permission.granted && permission.canAskAgain) void ask();
  }, [visible, permission?.granted]); // eslint-disable-line react-hooks/exhaustive-deps

  const read = (code: string) => {
    if (paused) return;
    const now = Date.now();
    if (!code || (last.current && last.current.code === code && now - last.current.at < SAME_CODE_MS)) return;
    last.current = { code, at: now };
    setPaused(true);
    onCode(code);
  };
  /** Next: read again. The same code may be read again now -- it is the next packet of it. */
  const next = () => {
    last.current = null;
    setPaused(false);
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <View style={styles.wrap}>
        {visible && permission?.granted ? (
          <CameraView
            style={StyleSheet.absoluteFill}
            facing="back"
            enableTorch={light}
            barcodeScannerSettings={{ barcodeTypes: CODES }}
            onBarcodeScanned={paused ? undefined : (r) => read(String(r.data ?? '').trim())}
          />
        ) : (
          <View style={styles.center}>
            <Text style={styles.ask}>{t('cam.needPermission')}</Text>
            {permission && !permission.granted ? (
              <Pressable style={styles.btn} onPress={() => void ask()}>
                <Text style={styles.btnText}>{t('cam.allow')}</Text>
              </Pressable>
            ) : null}
          </View>
        )}
        {/* Where to hold the code: a frame in the middle, the rest dimmed. */}
        <View style={styles.frameBox} pointerEvents="none">
          <View style={styles.frame} />
        </View>
        <View style={styles.top}>
          <Text style={styles.hint}>{t('cam.hint')}</Text>
        </View>
        <View style={styles.bottom}>
          {note ? (
            <Text style={[styles.note, note.bad ? styles.noteBad : null]} numberOfLines={2}>{note.text}</Text>
          ) : null}
          {/* Its unit (build 115): the line's units, each in its size's colour. */}
          {note?.key && onUnit && units && units.length > 1 ? (
            <View style={styles.unitRow}>
              {units.map((u) => {
                const tone = unitTone(units, u.code);
                const on = u.code === unit;
                return (
                  <Pressable
                    key={u.code}
                    style={[styles.unitChip, { backgroundColor: tone.bg, borderColor: on ? '#ffffff' : tone.border }, on && styles.unitChipOn]}
                    onPress={() => { if (note.key) onUnit(note.key, u.code); }}
                    accessibilityRole="radio"
                    accessibilityState={{ selected: on }}
                    accessibilityLabel={t('cam.unit') + ' ' + (u.label || u.code)}
                  >
                    <Text style={[styles.unitChipText, { color: tone.ink }]}>{u.label || u.code}</Text>
                  </Pressable>
                );
              })}
            </View>
          ) : null}
          {/* How many of what was just scanned: one less, typed, one more (build 111). */}
          {note?.key && note.qty != null && onQty ? (
            <View style={styles.qtyRow}>
              <Pressable style={styles.qtyStep} onPress={() => setQty((note.qty ?? 1) - 1)} accessibilityLabel={t('cam.less')}>
                <Text style={styles.qtyStepText}>−</Text>
              </Pressable>
              <TextInput
                style={styles.qtyBox}
                value={qtyText}
                keyboardType="decimal-pad"
                selectTextOnFocus
                accessibilityLabel={t('cam.qty')}
                onChangeText={(v) => {
                  const clean = v.replace(/[^\d.]/g, '').slice(0, 7);
                  setQtyText(clean);
                  const n = Number(clean);
                  if (clean !== '' && Number.isFinite(n) && n > 0) setQty(n);
                }}
              />
              <Pressable style={styles.qtyStep} onPress={() => setQty((note.qty ?? 0) + 1)} accessibilityLabel={t('cam.more')}>
                <Text style={styles.qtyStepText}>+</Text>
              </Pressable>
            </View>
          ) : null}
          <View style={styles.row}>
            <Pressable style={[styles.btn, styles.plain, light ? styles.on : null]} onPress={() => setLight(!light)}>
              <Text style={[styles.btnText, styles.plainText, light ? styles.onText : null]}>🔦 {t('cam.light')}</Text>
            </Pressable>
            {/* Stopped after a read (build 115): Next reads the next code. */}
            {paused ? (
              <Pressable style={[styles.btn, styles.nextBtn]} onPress={next} accessibilityRole="button">
                <Text style={styles.btnText}>{t('cam.next') + ' ›'}</Text>
              </Pressable>
            ) : (
              <View style={[styles.btn, styles.plain]}>
                <Text style={[styles.btnText, styles.plainText]}>{t('cam.scanning')}</Text>
              </View>
            )}
            <Pressable style={styles.btn} onPress={onClose}>
              <Text style={styles.btnText}>{t('cam.done')}</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: '#000' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 16 },
  ask: { color: '#fff', fontSize: 17, textAlign: 'center' },
  frameBox: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center' },
  frame: {
    width: '62%', maxWidth: 520, aspectRatio: 1.6, borderWidth: 3, borderColor: '#ffffff', borderRadius: R.md,
    backgroundColor: 'transparent',
  },
  top: { position: 'absolute', top: 40, left: 16, right: 16, alignItems: 'center' },
  hint: {
    color: '#fff', fontSize: 16, fontWeight: '700', textAlign: 'center',
    backgroundColor: 'rgba(0,0,0,0.55)', paddingHorizontal: 14, paddingVertical: 8, borderRadius: R.sm, overflow: 'hidden',
  },
  bottom: { position: 'absolute', bottom: 28, left: 16, right: 16, alignItems: 'center', gap: 12 },
  note: {
    color: C.ink, backgroundColor: C.accentWash, fontSize: 16, fontWeight: '700', textAlign: 'center',
    paddingHorizontal: 14, paddingVertical: 8, borderRadius: R.sm, overflow: 'hidden', maxWidth: 640,
  },
  noteBad: { color: C.danger, backgroundColor: C.dangerWash },
  unitRow: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 8, maxWidth: 640 },
  unitChip: { minWidth: 72, paddingHorizontal: 16, paddingVertical: 10, borderRadius: R.sm, borderWidth: 2, alignItems: 'center' },
  unitChipOn: { borderWidth: 4 },
  unitChipText: { fontSize: 18, fontWeight: '800' },
  nextBtn: { backgroundColor: '#1f6fd1', minWidth: 160 },
  qtyRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  qtyStep: { width: 56, height: 52, borderRadius: R.sm, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(255,255,255,0.92)' },
  qtyStepText: { fontSize: 28, fontWeight: '800', color: C.ink },
  qtyBox: {
    width: 110, height: 52, borderRadius: R.sm, backgroundColor: '#fff', color: C.ink,
    fontSize: 24, fontWeight: '800', textAlign: 'center', paddingVertical: 0,
  },
  row: { flexDirection: 'row', gap: 12 },
  btn: { backgroundColor: C.accent, paddingHorizontal: 22, paddingVertical: 14, borderRadius: R.sm, minWidth: 120, alignItems: 'center' },
  btnText: { color: C.accentInk, fontSize: 17, fontWeight: '800' },
  plain: { backgroundColor: 'rgba(255,255,255,0.9)' },
  plainText: { color: C.ink },
  on: { backgroundColor: C.gold },
  onText: { color: '#fff' },
});
