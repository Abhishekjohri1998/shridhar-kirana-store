import { NativeModules, PermissionsAndroid, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { planPrintWrites, type PrintSpeed } from '@shridhar/shared';
import { bytesToBase64 } from '../lib/base64';

const PRINTER_KEY = 'shridhar.printer';
/** This device's choice of when the printer is let go for other apps (build 110). */
export const LET_GO_KEY = 'shridhar.printerLetGo';

export type PairedPrinter = { name: string; address: string };

/**
 * Bluetooth Classic printing.
 *
 * This is the reason the phone app exists. A browser cannot open an SPP/RFCOMM socket -- that is
 * a hard limit of every browser -- and most cheap portable thermal printers, very likely the
 * Shreyans SRS583, speak only Classic. Android can open one directly, so from here the printer
 * needs no RawBT in between and no COM port on a PC.
 */
function nativeModule(): any | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const mod = require('react-native-bluetooth-classic');
    return mod?.default ?? mod ?? null;
  } catch {
    // Absent in Expo Go, which has no custom native code. The installed APK has it.
    return null;
  }
}

export function isPrintingAvailable(): boolean {
  return Platform.OS === 'android' && nativeModule() != null;
}

export class PrinterError extends Error {}

/** How long one band may wait on the printer, and a connection on an answer, before we say so. */
const WRITE_TIMEOUT_MS = 12000;
const CONNECT_TIMEOUT_MS = 30000;

/**
 * When the printer is let go, so another app on the tablet (or a phone) can print on it. These
 * printers take one connection at a time: held all day, the other app could not print, and when it
 * took the printer over, the next slip here failed until the chip was tapped (build 99, 45 s after
 * the last slip; build 101, 3 s). Build 110: letting go a few seconds after every slip meant nearly
 * every bill waited on a fresh connection before it printed, so it is this device's choice now:
 *
 * - 'leave' (the default): held while Billing is open and in front; let go the moment the app goes
 *   to the background, and after 5 minutes with no slip.
 * - 'minute': let go a minute after the last slip.
 * - 'now': let go right after each slip (the old way, the slowest).
 */
export type LetGoMode = 'leave' | 'minute' | 'now';
export const LET_GO_MODES: readonly LetGoMode[] = ['leave', 'minute', 'now'];

/** A stored choice read back; anything else is the default. */
export function readLetGo(raw: unknown): LetGoMode {
  return raw === 'minute' || raw === 'now' || raw === 'leave' ? raw : 'leave';
}

let letGo: LetGoMode = 'leave';
/**
 * How long the printer is held after a slip, per mode; and, in 'now', after a quiet warm-up (which
 * has to last until Print is pressed, so it is not a few seconds).
 */
const holdMs = { now: 3000, minute: 60_000, leave: 5 * 60_000, warmNow: 60_000 };
let releaseTimer: ReturnType<typeof setTimeout> | null = null;
/** Connects and slips under way. The background never pulls the printer from under one. */
let inUse = 0;
/** The app went to the background during one of them: let go as soon as it is done. */
let letGoWhenDone: string | null = null;

/** The mode this device uses. A printer held now is let go by the new rule, from now. */
export function setPrinterLetGo(mode: LetGoMode, address?: string): void {
  letGo = readLetGo(mode);
  if (address && releaseTimer) releasePrinterLater(address);
}

export function printerLetGo(): LetGoMode {
  return letGo;
}

export async function loadPrinterLetGo(): Promise<LetGoMode> {
  try {
    return readLetGo(await AsyncStorage.getItem(LET_GO_KEY));
  } catch {
    return 'leave';
  }
}

export async function savePrinterLetGo(mode: LetGoMode): Promise<void> {
  try { await AsyncStorage.setItem(LET_GO_KEY, mode); } catch { /* just not remembered */ }
}

/** Tests shorten the wait after a slip in 'now' (the old single figure). */
export function setPrinterReleaseForTests(ms: number): void {
  holdMs.now = ms;
}

/** Tests shorten every wait. */
export function setPrinterHoldForTests(ms: Partial<typeof holdMs>): void {
  Object.assign(holdMs, ms);
}

/** Tests: no timer left behind, nothing in use, so the next case starts clean. */
export function resetPrinterForTests(): void {
  holdPrinter();
  inUse = 0;
  letGoWhenDone = null;
  inflight.clear();
}

/**
 * Let the printer go a while after the last use, by this device's mode, unless something prints
 * meanwhile. `warm`: after a quiet connect, not a slip.
 */
export function releasePrinterLater(address: string, warm = false): void {
  if (releaseTimer) clearTimeout(releaseTimer);
  const ms = letGo === 'now' && warm ? holdMs.warmNow : holdMs[letGo];
  releaseTimer = setTimeout(() => {
    releaseTimer = null;
    if (inUse > 0) { letGoWhenDone = address; return; }
    void disconnectPrinter(address);
  }, ms);
}

/**
 * The app went to the background (build 110): the printer is let go now, so the app the shop
 * switched to can print. A slip or a connect under way finishes first, then lets go.
 */
export function releasePrinterNow(address: string): void {
  holdPrinter();
  if (inUse > 0) { letGoWhenDone = address; return; }
  void disconnectPrinter(address);
}

function holdPrinter(): void {
  if (releaseTimer) clearTimeout(releaseTimer);
  releaseTimer = null;
}

/** After a slip or a connect: let go now if the background asked meanwhile, else by the mode. */
function doneWithPrinter(address: string, warm: boolean): void {
  inUse = Math.max(0, inUse - 1);
  if (inUse > 0) return;
  if (letGoWhenDone === address) {
    letGoWhenDone = null;
    holdPrinter();
    void disconnectPrinter(address);
    return;
  }
  letGoWhenDone = null;
  releasePrinterLater(address, warm);
}

/**
 * One connect at a time per printer (build 110): a warm-up and a print, or two taps on the chip,
 * share the one under way instead of opening a second RFCOMM socket at once.
 */
const inflight = new Map<string, Promise<void>>();
function connectShared(bt: any, address: string): Promise<void> {
  const going = inflight.get(address);
  if (going) return going;
  const mine: Promise<void> = connect(bt, address).finally(() => {
    if (inflight.get(address) === mine) inflight.delete(address);
  });
  inflight.set(address, mine);
  return mine;
}

/** Waits for a connect already under way, if any; its failure is the caller's to retry. */
async function settleInflight(address: string): Promise<void> {
  const going = inflight.get(address);
  if (going) {
    try { await going; } catch { /* a quiet warm-up that failed: this caller connects itself */ }
  }
}

const IN_USE = 'The printer did not answer. If another app or phone is printing on it, wait a moment or close that app, then try again.';

/**
 * One band to the printer, off the thread the screens are drawn on (printWrite, build 97): with the
 * library's own write, a printer out of range or out of paper froze the whole app. An older build,
 * or a library that cannot be reached, writes the old way.
 */
async function writeBand(bt: any, address: string, bytes: Uint8Array): Promise<boolean> {
  const data = bytesToBase64(bytes);
  const write = (NativeModules as any)?.ShridharNative?.printWrite as
    ((address: string, data: string, timeoutMs: number) => Promise<boolean>) | undefined;
  if (typeof write === 'function') {
    try {
      return (await write(address, data, WRITE_TIMEOUT_MS)) !== false;
    } catch (e) {
      if ((e as { code?: string } | null)?.code !== 'UNSUPPORTED') {
        throw new PrinterError(e instanceof Error ? e.message : String(e));
      }
    }
  }
  return (await bt.writeToDevice(address, data, 'base64')) !== false;
}

/** One try at connecting, never waiting for ever. */
async function connectOnce(bt: any, address: string): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new PrinterError('The printer did not answer. Check it is on and in range.')), CONNECT_TIMEOUT_MS);
  });
  try {
    await Promise.race([bt.connectToDevice(address, { CONNECTOR_TYPE: 'rfcomm', DELIMITER: '', READ_SIZE: 1024 }), late]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Connects, trying a second time a moment later: another app that has just printed may still be
 * letting the printer go (build 99). A printer that still does not answer is said so.
 */
async function connect(bt: any, address: string): Promise<void> {
  // What Android said is kept on the end: "not paired" and "busy" need different fixes.
  const said = (e: unknown) => IN_USE + ' (' + (e instanceof Error ? e.message : String(e)) + ')';
  try {
    await connectOnce(bt, address);
  } catch (first) {
    if (first instanceof PrinterError && /did not answer/.test(first.message)) throw new PrinterError(IN_USE);
    await sleep(1500);
    try {
      await connectOnce(bt, address);
    } catch (again) {
      throw new PrinterError(said(again));
    }
  }
}

/** Drops the library's idea of a connection the printer has already let go of. */
async function forget(bt: any, address: string): Promise<void> {
  try { await bt.disconnectFromDevice(address); } catch { /* already gone */ }
}

/** Android 12 split Bluetooth out of location into its own runtime permissions. */
async function ensurePermissions(): Promise<void> {
  if (Platform.OS !== 'android') return;
  const api = typeof Platform.Version === 'number' ? Platform.Version : parseInt(String(Platform.Version), 10);
  if (api < 31) return;
  const wanted = [
    PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT,
    PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN,
  ].filter(Boolean) as string[];
  const granted = await PermissionsAndroid.requestMultiple(wanted as never[]);
  const denied = wanted.filter((p) => granted[p as never] !== PermissionsAndroid.RESULTS.GRANTED);
  if (denied.length) {
    throw new PrinterError(
      'Bluetooth permission was refused. Allow it in Settings › Apps › Shridhar Billing › Permissions.',
    );
  }
}

function requireModule(): any {
  const bt = nativeModule();
  if (!bt) {
    throw new PrinterError(
      'Bluetooth printing needs the installed app. Inside Expo Go you can bill and preview, but not print.',
    );
  }
  return bt;
}

/** Printers are paired once in Android's own Bluetooth settings; only bonded devices are listed. */
export async function listPairedPrinters(): Promise<PairedPrinter[]> {
  const bt = requireModule();
  await ensurePermissions();
  if ((await bt.isBluetoothEnabled()) === false) {
    throw new PrinterError('Bluetooth is off. Turn it on and try again.');
  }
  const devices = await bt.getBondedDevices();
  return (devices ?? [])
    .map((d: any) => ({ name: String(d?.name ?? d?.address ?? 'Unknown'), address: String(d?.address ?? '') }))
    .filter((d: PairedPrinter) => d.address.length > 0);
}

export async function loadSavedPrinter(): Promise<PairedPrinter | null> {
  try {
    const raw = await AsyncStorage.getItem(PRINTER_KEY);
    return raw ? (JSON.parse(raw) as PairedPrinter) : null;
  } catch {
    return null;
  }
}

export async function saveSelectedPrinter(printer: PairedPrinter | null): Promise<void> {
  try {
    if (printer) await AsyncStorage.setItem(PRINTER_KEY, JSON.stringify(printer));
    else await AsyncStorage.removeItem(PRINTER_KEY);
  } catch {
    /* the choice just will not be remembered */
  }
}

async function connected(bt: any, address: string): Promise<boolean> {
  try {
    return (await bt.isDeviceConnected(address)) === true;
  } catch {
    return false;
  }
}

let sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Tests swap the clock out so a paced slip does not take seconds per case. */
export function setPrintSleepForTests(fn: (ms: number) => Promise<void>): void {
  sleep = fn;
}

/**
 * Writes the slip band by band, paced to the speed the head burns it (see planPrintWrites). These
 * printers hold a few hundred bytes and silently drop whatever overruns.
 */
export async function printBytes(address: string, bytes: Uint8Array, speed: PrintSpeed = 'fast'): Promise<void> {
  const bt = requireModule();
  await ensurePermissions();

  // Asked before connecting, so the shopkeeper is told "Bluetooth is off" rather than whatever
  // the native module says about an adapter -- which is what reached the counter as
  // "Bluetooth mAdapter is not enabled".
  if ((await bt.isBluetoothEnabled()) === false) {
    throw new PrinterError('Bluetooth is off. Turn it on and try again.');
  }

  holdPrinter();
  inUse += 1;
  try {
    // A warm-up already connecting: wait for it rather than open a second connection.
    await settleInflight(address);
    const held = await connected(bt, address);
    if (!held) await connectShared(bt, address);
    let first = true;
    for (const step of planPrintWrites(bytes, speed)) {
      let ok: boolean;
      try {
        ok = await writeBand(bt, address, step.bytes);
      } catch (e) {
        ok = false;
        if (!(first && held)) throw e;
      }
      if (!ok && first && held) {
        // The connection we held was taken over by another app since the last slip, and nothing of
        // this one has printed yet: connect afresh and send it again from the start.
        await forget(bt, address);
        await connectShared(bt, address);
        ok = await writeBand(bt, address, step.bytes);
      }
      if (!ok) {
        throw new PrinterError('The printer stopped accepting data. Check it is on and in range.');
      }
      first = false;
      if (step.waitAfterMs > 0) await sleep(step.waitAfterMs);
    }
  } finally {
    // Printed or not, the printer is let go in a while (by the mode), for whichever app needs it next.
    doneWithPrinter(address, false);
  }
}

/**
 * Whether the chosen printer is connected right now, for the Bill screen's printer chip. Never
 * throws and never asks for anything: a status, not an action.
 */
export async function printerStatus(address: string): Promise<'connected' | 'disconnected' | 'off'> {
  const bt = nativeModule();
  if (!bt) return 'disconnected';
  try {
    if ((await bt.isBluetoothEnabled()) === false) return 'off';
  } catch {
    return 'disconnected';
  }
  return (await connected(bt, address)) ? 'connected' : 'disconnected';
}

/** Connects to the printer now (the chip's tap), so the first print does not wait on it. */
export async function connectPrinter(address: string): Promise<void> {
  const bt = requireModule();
  await ensurePermissions();
  if ((await bt.isBluetoothEnabled()) === false) throw new PrinterError('Bluetooth is off. Turn it on and try again.');
  await connectHeld(bt, address);
}

/** Connected (sharing a connect under way), then held by the mode as after a warm-up. */
async function connectHeld(bt: any, address: string): Promise<void> {
  const already = (await connected(bt, address)) && !inflight.has(address);
  if (already) {
    // Held already: its release time stays what the last slip set (a warm-up is not a slip).
    if (!releaseTimer && inUse === 0) releasePrinterLater(address, true);
    return;
  }
  holdPrinter();
  inUse += 1;
  try {
    await settleInflight(address);
    if (!(await connected(bt, address))) await connectShared(bt, address);
  } finally {
    doneWithPrinter(address, true);
  }
}

/** Whether the Bluetooth permissions are already granted, without asking for them. */
async function permissionsHeld(): Promise<boolean> {
  if (Platform.OS !== 'android') return false;
  const api = typeof Platform.Version === 'number' ? Platform.Version : parseInt(String(Platform.Version), 10);
  if (api < 31) return true;
  const ask = (PermissionsAndroid as any).check as ((p: string) => Promise<boolean>) | undefined;
  if (typeof ask !== 'function') return true;
  try {
    const perms = [PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT].filter(Boolean) as string[];
    for (const p of perms) if (!(await ask(p))) return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * A quiet connect ahead of Print (build 110): when a bill gets its first line, when its details open,
 * when the app comes back with a bill on it. Never asks for a permission, never throws, says
 * nothing: resolves to whether the printer is connected now, for the chip.
 */
export async function warmPrinter(address: string): Promise<boolean> {
  const bt = nativeModule();
  if (!bt) return false;
  try {
    if (!(await permissionsHeld())) return false;
    if ((await bt.isBluetoothEnabled()) === false) return false;
    await connectHeld(bt, address);
    return await connected(bt, address);
  } catch {
    return false;
  }
}

export async function disconnectPrinter(address: string): Promise<void> {
  const bt = nativeModule();
  if (!bt) return;
  try {
    await bt.disconnectFromDevice(address);
  } catch {
    /* already gone */
  }
}
