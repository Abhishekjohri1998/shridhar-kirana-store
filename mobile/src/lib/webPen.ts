import AsyncStorage from '@react-native-async-storage/async-storage';
import { DeviceEventEmitter, NativeModules, Platform } from 'react-native';

/*
 * The pen in the Stock tab (build 100). By default the stock page decides where the pen writes, as
 * Chrome does: handwriting only over a text box. The switch in Settings -> This device brings back
 * the old way, Android's handwriting forced on over the whole page (builds 69-99), for a tablet
 * where writing in the stock boxes works only that way. Kept on this device.
 */
const KEY = 'shridhar.webPen';
const EVENT = 'shridhar.webPenChanged';

type Mod = { setWebHandwriting?: (on: boolean) => void } | undefined;
const mod: Mod = Platform.OS === 'android' ? (NativeModules.ShridharNative as Mod) : undefined;

/** Whether this build has the switch (100 on). */
export function hasWebPenSwitch(): boolean {
  return typeof mod?.setWebHandwriting === 'function';
}

export async function readWebPen(): Promise<boolean> {
  try { return (await AsyncStorage.getItem(KEY)) === '1'; } catch { return false; }
}

/** On app start: the choice this device made, handed to the native side. */
export async function applySavedWebPen(): Promise<void> {
  const on = await readWebPen();
  try { mod?.setWebHandwriting?.(on); } catch { /* an older build */ }
}

/** The switch: saved, handed on, and the stock page opened again so it takes effect. */
export async function setWebPen(on: boolean): Promise<void> {
  try { await AsyncStorage.setItem(KEY, on ? '1' : '0'); } catch { /* kept for this run only */ }
  try { mod?.setWebHandwriting?.(on); } catch { /* an older build */ }
  DeviceEventEmitter.emit(EVENT);
}

/** The Stock window listens, to open its page again. Returns the unsubscribe. */
export function onWebPenChange(fn: () => void): () => void {
  const sub = DeviceEventEmitter.addListener(EVENT, fn);
  return () => sub.remove();
}

/*
 * The app's own writing strip over the Stock tab (builds 101-104), off from build 105: it sat above
 * the keyboard whenever a stock box was in use, and the box itself went out of sight. The page now
 * keeps the box in use above the keyboard instead. The switch brings the strip back, for the pen.
 */
const STRIP_KEY = 'shridhar.penStrip';
const STRIP_EVENT = 'shridhar.penStripChanged';

export async function readPenStrip(): Promise<boolean> {
  try { return (await AsyncStorage.getItem(STRIP_KEY)) === '1'; } catch { return false; }
}

export async function setPenStrip(on: boolean): Promise<void> {
  try { await AsyncStorage.setItem(STRIP_KEY, on ? '1' : '0'); } catch { /* kept for this run only */ }
  DeviceEventEmitter.emit(STRIP_EVENT, on);
}

/** The Stock window listens. Returns the unsubscribe. */
export function onPenStripChange(fn: (on: boolean) => void): () => void {
  const sub = DeviceEventEmitter.addListener(STRIP_EVENT, fn);
  return () => sub.remove();
}
