import { useEffect, useRef, useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { CameraView, useCameraPermissions, type BarcodeType } from 'expo-camera';
import type { MsgKey } from '@shridhar/shared';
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
  visible, onCode, onClose, note, t,
}: {
  visible: boolean;
  onCode: (code: string) => void;
  onClose: () => void;
  /** What the last code did, from the Bill screen ("Sugar added"). */
  note: { text: string; bad?: boolean } | null;
  t: Translate;
}) {
  const [permission, ask] = useCameraPermissions();
  const [light, setLight] = useState(false);
  const last = useRef<{ code: string; at: number } | null>(null);

  useEffect(() => {
    if (!visible) { setLight(false); return; }
    last.current = null;
    if (permission && !permission.granted && permission.canAskAgain) void ask();
  }, [visible, permission?.granted]); // eslint-disable-line react-hooks/exhaustive-deps

  const read = (code: string) => {
    const now = Date.now();
    if (!code || (last.current && last.current.code === code && now - last.current.at < SAME_CODE_MS)) return;
    last.current = { code, at: now };
    onCode(code);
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
            onBarcodeScanned={(r) => read(String(r.data ?? '').trim())}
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
          <View style={styles.row}>
            <Pressable style={[styles.btn, styles.plain, light ? styles.on : null]} onPress={() => setLight(!light)}>
              <Text style={[styles.btnText, styles.plainText, light ? styles.onText : null]}>🔦 {t('cam.light')}</Text>
            </Pressable>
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
  row: { flexDirection: 'row', gap: 12 },
  btn: { backgroundColor: C.accent, paddingHorizontal: 22, paddingVertical: 14, borderRadius: R.sm, minWidth: 120, alignItems: 'center' },
  btnText: { color: C.accentInk, fontSize: 17, fontWeight: '800' },
  plain: { backgroundColor: 'rgba(255,255,255,0.9)' },
  plainText: { color: C.ink },
  on: { backgroundColor: C.gold },
  onText: { color: '#fff' },
});
