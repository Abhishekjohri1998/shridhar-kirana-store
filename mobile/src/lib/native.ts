import { DeviceEventEmitter, NativeModules, Platform } from 'react-native';

/*
 * The app's own small native module, written into the android project by
 * mobile/plugins/withStylus.js. Absent in Expo Go, in a build made before the plugin, and on
 * anything but Android -- every caller here copes with that.
 */
type ShridharNative = {
  shareToWhatsApp: (phoneE164: string, fileUri: string, text: string) => Promise<string>;
  /** Absent in builds before 90. */
  shareFileToWhatsApp?: (phoneE164: string, fileUri: string, text: string, mime: string) => Promise<string>;
  /** Absent in builds before 59. */
  setSuggestOpen?: (open: boolean) => void;
  /** Absent in builds before 62. */
  setTakeEnter?: (on: boolean) => void;
  /** Absent in builds before 63. */
  setShortcuts?: (level: number) => void;
  /** Absent in builds before 67. */
  setUnitMenuOpen?: (open: boolean) => void;
  /** Absent in builds before 79. */
  refreshHandwriting?: () => void;
  /** Absent in builds before 87. */
  setScanCatch?: (on: boolean) => void;
  /** Absent in builds before 117. */
  setTextPen?: (on: boolean) => void;
  /** Absent in builds before 119. */
  setPenStrips?: (on: boolean) => void;
  /** Absent in builds before 102. */
  msSinceStylus?: () => Promise<number>;
  /** Absent in builds before 97. */
  printWrite?: (address: string, base64: string, timeoutMs: number) => Promise<boolean>;
};

const mod: ShridharNative | undefined =
  Platform.OS === 'android' ? (NativeModules.ShridharNative as ShridharNative | undefined) : undefined;

/** Whether the S Pen's button (or its eraser end) is held right now. */
let penHeld = false;

if (mod) {
  DeviceEventEmitter.addListener('penButton', (e: { down?: boolean }) => {
    penHeld = e?.down === true;
  });
}

export function penButtonHeld(): boolean {
  return penHeld;
}

export function hasNativeWhatsApp(): boolean {
  return mod != null;
}

/**
 * Opens WhatsApp in this number's chat with the picture attached; the shopkeeper taps Send.
 * Rejects when WhatsApp is not there (or the module is not in this build), so the caller can
 * fall back to the share sheet.
 */
export async function shareToWhatsApp(phoneE164: string, fileUri: string, text: string): Promise<void> {
  if (!mod) throw new Error('no native module');
  await mod.shareToWhatsApp(phoneE164, fileUri, text);
}

/** Whether this build can hand WhatsApp a file other than a picture (build 90 on). */
export function whatsAppTakesPdf(): boolean {
  return typeof mod?.shareFileToWhatsApp === 'function';
}

/** As shareToWhatsApp, for any file: the bill's PDF. Rejects on a build before 90. */
export async function shareFileToWhatsApp(phoneE164: string, fileUri: string, text: string, mime: string): Promise<void> {
  if (!mod?.shareFileToWhatsApp) throw new Error('no native module');
  await mod.shareFileToWhatsApp(phoneE164, fileUri, text, mime);
}

/** A key from a hardware keyboard, read natively: React Native's TextInput never reports arrows. */
export type HwKey = 'up' | 'down' | 'enter' | 'left' | 'right' | 'escape';
const HW_KEYS: HwKey[] = ['up', 'down', 'enter', 'left', 'right', 'escape'];

/**
 * Up, Down and Enter from a keyboard plugged into the tablet, while a text box has the cursor.
 * Returns the unsubscribe. Does nothing on a build without the module, and the on-screen
 * keyboard never sends these.
 */
export function onHardwareKey(fn: (key: HwKey) => void): () => void {
  if (!mod) return () => undefined;
  const sub = DeviceEventEmitter.addListener('hwKey', (e: { key?: string }) => {
    if (HW_KEYS.includes(e?.key as HwKey)) fn(e.key as HwKey);
  });
  return () => sub.remove();
}

/**
 * Tells the native side whether a suggestion list is showing: only then are Up and Down kept
 * from moving the cursor in the box, so they move through the list instead.
 */
export function setSuggestOpen(open: boolean): void {
  try { mod?.setSuggestOpen?.(open); } catch { /* an older build */ }
}

/**
 * Tells the native side a line's unit list is open (build 67): Left, Right, Enter and Escape are
 * then its, whatever has focus -- sent here as hwKey 'left' | 'right' | 'enter' | 'escape' and
 * kept from the text box, the keyboard app and Back.
 */
export function setUnitMenuOpen(open: boolean): void {
  try { mod?.setUnitMenuOpen?.(open); } catch { /* an older build */ }
}

/**
 * Tells the native side a bill box has the cursor, so a hardware Enter is used up there and
 * reaches JavaScript once, as `hwKey` 'enter', instead of also going on to the text box (where
 * Android submitted it twice and moved the cursor down on its own). The caller then does what
 * the box's submit would have done.
 */
export function setTakeEnter(on: boolean): void {
  try { mod?.setTakeEnter?.(on); } catch { /* an older build */ }
}

/** Whether this build takes Enter natively (62 on); before that the box's own submit does. */
export function takesEnter(): boolean {
  return typeof mod?.setTakeEnter === 'function';
}

/** A shortcut chord from a hardware keyboard (build 63), as shared/src/shortcuts.ts reads it. */
export type HwShortcut = { key: string; ctrl: boolean; shift: boolean; alt: boolean };

/**
 * Keyboard shortcuts read natively: F1-F8, Ctrl+PageUp/PageDown, Alt+H/C, Ctrl+A/P/S,
 * Ctrl+Shift+P. Only sent while switched on with setShortcuts. Returns the unsubscribe.
 */
export function onHardwareShortcut(fn: (e: HwShortcut) => void): () => void {
  if (!mod) return () => undefined;
  const sub = DeviceEventEmitter.addListener('hwShortcut', (e: Partial<HwShortcut>) => {
    if (typeof e?.key !== 'string') return;
    fn({ key: e.key, ctrl: e.ctrl === true, shift: e.shift === true, alt: e.alt === true });
  });
  return () => sub.remove();
}

/**
 * Which shortcuts the native side keeps from everything else: 0 none, 1 F1 alone (any screen
 * of the billing app, and Stock), 2 the bill screen's whole list.
 */
export function setShortcuts(level: 0 | 1 | 2): void {
  try { mod?.setShortcuts?.(level); } catch { /* an older build */ }
}

/**
 * A barcode read by a scanner paired as a keyboard (build 87): the code, once per scan. Only
 * sent while setScanCatch is on. Returns the unsubscribe; does nothing on an older build.
 */
export function onHardwareScan(fn: (code: string) => void): () => void {
  if (!mod) return () => undefined;
  const sub = DeviceEventEmitter.addListener('hwScan', (e: { code?: unknown }) => {
    if (typeof e?.code === 'string' && e.code) fn(e.code);
  });
  return () => sub.remove();
}

/**
 * Whether the native side reads a scanner's burst as a scan (build 87): on while the bill screen
 * shows. Off everywhere else, so on the Stock tab a scan types into the stock site's box.
 */
export function setScanCatch(on: boolean): void {
  try { mod?.setScanCatch?.(on); } catch { /* an older build */ }
}

/**
 * Build 102: milliseconds since the S Pen last touched or hovered over the glass, read natively;
 * null when it never has, or on an older build.
 */
export async function msSinceStylus(): Promise<number | null> {
  try {
    const ms = await mod?.msSinceStylus?.();
    return typeof ms === 'number' && ms >= 0 ? ms : null;
  } catch {
    return null;
  }
}

/*
 * The pen and the app's text boxes (build 117, the shop's asking). Writing an item in its strip on
 * the Bill screen kept waking the price box beside it -- Android starts handwriting from a stroke
 * near a box, not only on it -- and the writing went into the box. In Write mode the pen no longer
 * types into boxes; a tap still opens the keyboard, and Type mode (or any other screen) brings the
 * pen-into-box handwriting back.
 *
 * Type mode with a line turned to writing (build 119): the pen on that line's strip wrote into the
 * line above, where the cursor was. On such a bill the pen types only when it is right on a box.
 */
let billShowing = false;
let billWriting = false;
let billStrips = false;
function applyTextPen(): void {
  try {
    mod?.setTextPen?.(!(billShowing && billWriting));
    mod?.setPenStrips?.(billShowing && !billWriting && billStrips);
  } catch { /* an older build */ }
}
/** A line of the bill on screen shows a writing strip. */
export function setBillStrips(on: boolean): void {
  billStrips = on;
  applyTextPen();
}
/** The Bill screen is the one in front (App.tsx). */
export function setBillShowing(on: boolean): void {
  billShowing = on;
  applyTextPen();
}
/** The Bill screen's new lines are written (true) or typed (false). */
export function setBillWriting(on: boolean): void {
  billWriting = on;
  applyTextPen();
}

/** Whether this build reads a barcode scanner (87 on). */
export function readsScanner(): boolean {
  return typeof mod?.setScanCatch === 'function';
}

/**
 * Build 79: the Stock tab is on screen again. Switches S Pen handwriting back on for the stock
 * WebView and gives it focus natively. Does nothing on an older build.
 */
export function refreshHandwriting(): void {
  try { mod?.refreshHandwriting?.(); } catch { /* an older build */ }
}
