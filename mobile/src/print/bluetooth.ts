import { NativeModules, PermissionsAndroid, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { planPrintWrites, type PrintSpeed } from '@shridhar/shared';
import { bytesToBase64 } from '../lib/base64';

const PRINTER_KEY = 'shridhar.printer';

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
 * Build 99: the printer is let go this long after the last slip, so another app on the tablet (or
 * a phone) can print on it. These printers take one connection at a time: held all day, the other
 * app could not print, and when it took the printer over, the next slip here failed until the chip
 * was tapped. Within this time the next bill prints at once on the same connection.
 */
// Build 101: a few seconds, not 45 -- the printer takes one app at a time, and the shop's other app
// lost it for as long as this one held it. A few seconds still covers a second copy or a label run.
let releaseAfterMs = 3000;
let releaseTimer: ReturnType<typeof setTimeout> | null = null;

/** Tests shorten the wait. */
export function setPrinterReleaseForTests(ms: number): void {
  releaseAfterMs = ms;
}

/** Let the printer go a while after the last use, unless something prints meanwhile. */
export function releasePrinterLater(address: string): void {
  if (releaseTimer) clearTimeout(releaseTimer);
  releaseTimer = setTimeout(() => {
    releaseTimer = null;
    void disconnectPrinter(address);
  }, releaseAfterMs);
}

function holdPrinter(): void {
  if (releaseTimer) clearTimeout(releaseTimer);
  releaseTimer = null;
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
  try {
    const held = await connected(bt, address);
    if (!held) await connect(bt, address);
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
        await connect(bt, address);
        ok = await writeBand(bt, address, step.bytes);
      }
      if (!ok) {
        throw new PrinterError('The printer stopped accepting data. Check it is on and in range.');
      }
      first = false;
      if (step.waitAfterMs > 0) await sleep(step.waitAfterMs);
    }
  } finally {
    // Printed or not, the printer is let go in a while, for whichever app needs it next.
    releasePrinterLater(address);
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
  holdPrinter();
  try {
    if (!(await connected(bt, address))) await connect(bt, address);
  } finally {
    releasePrinterLater(address);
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
