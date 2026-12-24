import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Dimensions, Pressable, ScrollView, StyleSheet, Switch, Text, View, useWindowDimensions,
} from 'react-native';
import Constants from 'expo-constants';
import * as FileSystem from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import * as Updates from 'expo-updates';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  ERASE_WORD, RESTORE_WORD, LANGS, ROUND_STEPS, PAPERS, PAPER_KEYS, checkFooter, checkGstin, checkShopName, paperProfile,
  parseQuietDays,
  type Bill, type Lang, type MsgKey, type PaperKey,
  receiptStyleOf,
  receiptLangOf,
  PRINT_SPEEDS,
  printSpeedOf,
  type PrintSpeed,
} from '@shridhar/shared';
import { BackupPicker } from '../components/BackupPicker';
import { Dialog } from '../components/Dialog';
import { ScriptField } from '../components/ScriptField';
import { Button, Card, ErrorText, Field, Notice, SectionTitle } from '../components/ui';
import { usePrint } from '../lib/usePrint';
import { useHeldInsets } from '../lib/screenEdges';
import { ApiError, api, type StockEraseMode } from '../lib/api';
import { STOCK_SETTINGS_PAGES, openStockAt } from '../lib/stockNav';
import { useShop } from '../lib/useShop';
import { hasWebPenSwitch, readPenStrip, readWebPen, setPenStrip, setWebPen } from '../lib/webPen';
import { LET_GO_MODES, type LetGoMode, type PairedPrinter } from '../print/bluetooth';
import { C } from '../theme';

/** The four lines off the shop's own paper slip, so a test print checks the whole chain against a
 *  known answer: 1370. */
const TEST_BILL: Omit<Bill, 'at'> = {
  no: 0,
  lines: [
    { itemId: 'gana-enne', nameKn: 'ಗಾಣದ ಎಣ್ಣೆ', nameEn: 'Gana oil', qty: 5, rate: 110 },
    { itemId: 'menasinakayi', nameKn: 'ಮೆಣಸಿನಕಾಯಿ', nameEn: 'Chilli', qty: 5, rate: 123 },
    { itemId: 'ot', nameKn: 'OT', nameEn: 'OT', qty: 1, rate: 50 },
    { itemId: 'j-pulse', nameKn: 'J Pulse', nameEn: 'J Pulse', qty: 1, rate: 155 },
  ],
  total: 1370,
  paid: 1370,
  balance: 0,
  showBalance: false,
};

/** A row of choices that behaves like a radio group without pulling in a component library. */
function Choice<T extends string>({
  options, value, onChange,
}: {
  options: { key: T; label: string }[];
  value: T;
  onChange: (next: T) => void;
}) {
  return (
    <View style={styles.choiceRow}>
      {options.map((o) => (
        <Pressable
          key={o.key}
          onPress={() => onChange(o.key)}
          style={[styles.choice, value === o.key && styles.choiceOn]}
        >
          <Text style={[styles.choiceText, value === o.key && styles.choiceTextOn]}>{o.label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

export function SettingsScreen() {
  const shop = useShop();
  const printer = usePrint();
  const t = shop.t;
  /** Build 110: the words for each way of letting the printer go. */
  const letGoWords: Record<LetGoMode, { label: string; hint: string }> = {
    leave: { label: t('set.letGoLeave'), hint: t('set.letGoLeaveHint') },
    minute: { label: t('set.letGoMinute'), hint: t('set.letGoMinuteHint') },
    now: { label: t('set.letGoNow'), hint: t('set.letGoNowHint') },
  };
  const [shopName, setShopName] = useState(shop.settings.shopName);
  const [footer, setFooter] = useState(shop.settings.footer);
  const [gstin, setGstin] = useState(shop.settings.gstin ?? '');
  const [shopNameKn, setShopNameKn] = useState(shop.settings.shopNameKn ?? '');
  const [shopAddress, setShopAddress] = useState(shop.settings.shopAddress ?? '');
  const [shopAddressKn, setShopAddressKn] = useState(shop.settings.shopAddressKn ?? '');
  const [shopPhone, setShopPhone] = useState(shop.settings.shopPhone ?? '');
  const [footerKn, setFooterKn] = useState(shop.settings.footerKn ?? '');
  const [quiet, setQuiet] = useState(String(shop.settings.inactiveAfterDays));
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<MsgKey | null>(null);
  const [picker, setPicker] = useState<PairedPrinter[] | null>(null);
  const [scanning, setScanning] = useState(false);
  const [confirmServer, setConfirmServer] = useState(false);

  /**
   * What this device actually is, and what it gave the app.
   *
   * Written because three attempts to fix a tablet layout from a cropped screenshot all missed.
   * `window` against `screen` says whether Android handed the app the whole display or a
   * reduced one -- no arrangement of views can fill space the app was never given -- and
   * `shell` against `window` says whether the layout then used what it had.
   */
  const insets = useSafeAreaInsets();
  const edges = useHeldInsets();
  const win = useWindowDimensions();
  const screen = Dimensions.get('screen');
  const build = Constants.expoConfig?.android?.versionCode ?? '?';
  const version = Constants.expoConfig?.version ?? '?';
  const updateId = Updates.updateId ? Updates.updateId.slice(0, 8) : 'none (built-in)';
  const size = (w: number, h: number) => Math.round(w) + ' x ' + Math.round(h);

  useEffect(() => {
    setShopName(shop.settings.shopName);
    setFooter(shop.settings.footer);
    setGstin(shop.settings.gstin ?? '');
    setShopNameKn(shop.settings.shopNameKn ?? '');
    setShopAddress(shop.settings.shopAddress ?? '');
    setShopAddressKn(shop.settings.shopAddressKn ?? '');
    setShopPhone(shop.settings.shopPhone ?? '');
    setFooterKn(shop.settings.footerKn ?? '');
    setQuiet(String(shop.settings.inactiveAfterDays));
  }, [
    shop.settings.shopName, shop.settings.footer, shop.settings.gstin,
    shop.settings.shopNameKn, shop.settings.footerKn, shop.settings.shopAddress, shop.settings.shopAddressKn, shop.settings.shopPhone, shop.settings.inactiveAfterDays,
  ]);

  const save = async (patch: Parameters<typeof shop.saveSettings>[0], labelKey: MsgKey) => {
    setError(null);
    try {
      await shop.saveSettings(patch);
      // The key, not the rendered text: switching to Kannada would otherwise leave the
      // confirmation of that very switch sitting there in English.
      setSaved(labelKey);
      fadeAfter(2200, () => setSaved(null));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  /**
   * Run something once the shopkeeper stops typing.
   *
   * This section has no Save button -- each box saves itself -- and it used to do that on blur
   * alone. On Android tapping elsewhere does not take focus off a TextInput, so a shop name
   * typed and then left alone was never saved at all. Waiting for a pause in the typing needs no
   * blur and is not a request per keystroke either.
   */
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);
  /*
   * The confirmations clear themselves, and the handles are kept so they can be cancelled.
   * Without that, saving twice quickly left two timers running and the first one wiped the
   * second's message early -- and either could fire after the screen had gone.
   */
  const fading = useRef<ReturnType<typeof setTimeout>[]>([]);
  const fadeAfter = (ms: number, clear: () => void) => {
    fading.current.push(setTimeout(clear, ms));
  };
  useEffect(() => () => { for (const id of fading.current) clearTimeout(id); }, []);
  const afterTyping = useCallback((fn: () => void) => {
    if (pending.current) clearTimeout(pending.current);
    pending.current = setTimeout(fn, 900);
  }, []);
  useEffect(() => () => {
    if (pending.current) clearTimeout(pending.current);
  }, []);

  /*
   * Two ways into the same save, and they differ on purpose.
   *
   * `typing` is the pause after a keystroke: it saves what is valid and otherwise does nothing.
   * Clearing the box to retype must not put an error on screen and snap the old name back while
   * the shopkeeper is still mid-word. `left` is blur, where an invalid value is worth saying so
   * about, because the shopkeeper has finished.
   */
  const commitShopName = (next: string, typing: boolean) => {
    const checked = checkShopName(next);
    if (!checked.ok) {
      if (typing) return;
      setError(checked.error);
      setShopName(shop.settings.shopName);
      return;
    }
    setError(null);
    if (checked.value !== shop.settings.shopName) {
      void save({ shopName: checked.value }, 'set.savedShopName');
    }
  };

  const commitFooter = (next: string, typing: boolean) => {
    const checked = checkFooter(next);
    if (!checked.ok) {
      if (typing) return;
      setError(checked.error);
      setFooter(shop.settings.footer);
      return;
    }
    setError(null);
    if (checked.value !== shop.settings.footer) {
      void save({ footer: checked.value }, 'set.savedFooter');
    }
  };

  const commitShopNameKn = (next: string) => {
    const value = next.trim();
    if (value !== (shop.settings.shopNameKn ?? '')) {
      void save({ shopNameKn: value }, 'set.savedShopName');
    }
  };

  /** The address under the shop name, in either language; empty prints none. */
  const commitAddress = (key: 'shopAddress' | 'shopAddressKn' | 'shopPhone', next: string) => {
    const value = next.trim();
    if (value !== (shop.settings[key] ?? '')) void save({ [key]: value }, key === 'shopPhone' ? 'set.savedShopPhone' : 'set.savedShopAddress');
  };

  const commitFooterKn = (next: string) => {
    const value = next.trim();
    if (value !== (shop.settings.footerKn ?? '')) {
      void save({ footerKn: value }, 'set.savedFooter');
    }
  };

  /*
   * Erasing the book.
   *
   * `backedUp` is deliberately not remembered anywhere: it resets when the screen does, so the
   * backup has to be taken in the same sitting as the erase rather than once, months ago.
   */
  const [busy, setBusy] = useState<'backup' | 'erase' | null>(null);
  /*
   * This section's own failures, shown inside it.
   *
   * The page-wide error sits at the very top of a long screen. A refusal from a button at the
   * bottom appeared up there, out of sight, and read on the tablet as nothing happening at all.
   */
  const [dangerError, setDangerError] = useState<string | null>(null);
  const [backedUp, setBackedUp] = useState(false);
  const [erased, setErased] = useState<'all' | 'bills' | null>(null);
  const [resetPw, setResetPw] = useState('');
  /** The backup just taken holds billing only, because stock is not linked on this server. */
  const [billingOnly, setBillingOnly] = useState(false);
  /** What the erase does to stock's half: everything, or the stock with the items kept. */
  const [stockMode, setStockMode] = useState<StockEraseMode>('everything');
  const [erasedStock, setErasedStock] = useState<StockEraseMode | null>(null);
  const [resetWord, setResetWord] = useState('');

  const takeBackup = async () => {
    setDangerError(null);
    setBusy('backup');
    try {
      // Both books, billing's and stock's, in one file (stock null when it is not linked here).
      const data = await api.backupWhole();
      setBillingOnly(data.stock == null);
      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
      const path = FileSystem.cacheDirectory + 'shridhar-backup-' + stamp + '.json';
      await FileSystem.writeAsStringAsync(path, JSON.stringify(data, null, 2));
      // Handed to the share sheet rather than left in the app's own cache, which Android clears
      // whenever it likes -- the point is a copy somewhere the shop still has it afterwards.
      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(path, { mimeType: 'application/json', dialogTitle: t('set.backup') });
      }
      setBackedUp(true);
    } catch (e) {
      setDangerError(t('set.backupFailed') + ': ' + (e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(null);
    }
  };

  /** `keepCustomers` spares their names and numbers; the same password and word cover both. */
  const eraseEverything = async (keepCustomers = false) => {
    setDangerError(null);
    setBusy('erase');
    try {
      // Stock's half too whenever stock is linked, in the mode chosen; billing alone otherwise.
      const withStock = shop.stockOn ? stockMode : undefined;
      await api.eraseAll(resetPw, resetWord, keepCustomers, withStock);
      setErasedStock(withStock ?? null);
      setResetPw('');
      setResetWord('');
      setBackedUp(false);
      // Not reload: the books are gone, so the device has to let go of them rather than fetch
      // them again. Parked bills hold customers of their own, and one of those got written back.
      await shop.forgetEverything();
      setErased(keepCustomers ? 'bills' : 'all');
      fadeAfter(8000, () => setErased(null));
    } catch (e) {
      // A 404 from the reset endpoint is not "missing": it is the server saying no reset password
      // has been set on it, which deserves that explanation rather than a bare "not found".
      const off = e instanceof ApiError && e.status === 404;
      setDangerError(off
        ? t('set.eraseOff')
        : t('set.eraseFailed') + ': ' + (e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(null);
    }
  };

  /*
   * Restoring a backup. The file comes from Android's picker through BackupPicker, is checked to
   * be JSON here, and the server decides whether it is a backup of this shop.
   */
  const [restoreFile, setRestoreFile] = useState<{ name: string; text: string } | null>(null);
  const [restorePw, setRestorePw] = useState('');
  const [restoreWord, setRestoreWord] = useState('');
  const [restoring, setRestoring] = useState(false);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [restored, setRestored] = useState<{
    billing: { bills: number; customers: number; next: number; safety: string | null } | null;
    stock: { items: number; places: number; people: number } | null;
  } | null>(null);

  const pickedRestoreFile = (file: { name: string; text: string }) => {
    setRestoreError(null);
    setRestored(null);
    try {
      const parsed: unknown = JSON.parse(file.text);
      if (parsed == null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
      setRestoreFile(file);
    } catch {
      setRestoreFile(null);
      setRestoreError(t('set.restoreBadFile'));
    }
  };

  const restoreBackup = async () => {
    if (!restoreFile) return;
    setRestoreError(null);
    setRestoring(true);
    try {
      const out = await api.restore(restorePw, restoreWord, restoreFile.text);
      setRestorePw('');
      setRestoreWord('');
      setRestoreFile(null);
      const c = out.stock?.counts ?? {};
      setRestored({
        billing: out.restored ? {
          bills: out.restored.bills, customers: out.restored.customers,
          next: out.restored.nextBillNo, safety: out.safety?.file ?? null,
        } : null,
        stock: out.stock ? { items: c.items ?? 0, places: c.locations ?? 0, people: c.people ?? 0 } : null,
      });
      // The device lets go of what it held -- parked bills, the cached list -- and fetches the
      // restored book, settings included.
      await shop.forgetEverything();
    } catch (e) {
      const off = e instanceof ApiError && e.status === 404;
      setRestoreError(off
        ? t('set.restoreOff')
        : t('set.restoreFailed') + ': ' + (e instanceof Error ? e.message : String(e)));
    } finally {
      setRestoring(false);
    }
  };

  /** The copy the server saved before restoring, to the share sheet like the backup itself. */
  const shareSafety = async (file: string) => {
    setRestoreError(null);
    try {
      const data = await api.safetyBackup(file);
      const path = FileSystem.cacheDirectory + 'shridhar-' + file;
      await FileSystem.writeAsStringAsync(path, JSON.stringify(data));
      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(path, { mimeType: 'application/json', dialogTitle: t('set.safetyBackup') });
      }
    } catch (e) {
      setRestoreError(e instanceof Error ? e.message : String(e));
    }
  };

  const guard = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const paper = paperProfile(shop.settings.paper);

  return (
    <ScrollView style={styles.wrap} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      {error ? <ErrorText>{error}</ErrorText> : null}
      {saved ? <Notice>{t('set.saved', { what: t(saved) })}</Notice> : null}

      <Card style={styles.card}>
        <SectionTitle>{t('set.slipSection')}</SectionTitle>
        <Text style={styles.hint}>{receiptLangOf(shop.settings) === 'kn' ? t('set.slipNoteKn') : t('set.slipNoteEn')}</Text>
        <ScriptField
          label={t('set.shopName')}
          value={shopName}
          onChange={(next) => {
            setShopName(next);
            afterTyping(() => commitShopName(next, true));
          }}
          onCommit={(next) => {
            setShopName(next);
            commitShopName(next, false);
          }}
        />
        <ScriptField
          label={t('set.footer')}
          value={footer}
          onChange={(next) => {
            setFooter(next);
            afterTyping(() => commitFooter(next, true));
          }}
          onCommit={(next) => {
            setFooter(next);
            commitFooter(next, false);
          }}
        />
        {/* Boxes of their own, for a Kannada keypad: what a bill in Kannada prints (paperText). Left
            empty, nothing is printed; only the app's own screens fall back to the English ones. */}
        <Field
          label={t('set.shopNameKn')}
          value={shopNameKn}
          onChangeText={(next) => {
            setShopNameKn(next);
            afterTyping(() => commitShopNameKn(next));
          }}
          onBlur={() => commitShopNameKn(shopNameKn)}
        />
        <Field
          label={t('set.footerKn')}
          value={footerKn}
          onChangeText={(next) => {
            setFooterKn(next);
            afterTyping(() => commitFooterKn(next));
          }}
          onBlur={() => commitFooterKn(footerKn)}
        />

        {/* The address under the shop name, on the slip and the PDF. */}
        <Field
          label={t('set.shopAddress')}
          value={shopAddress}
          hint={t('set.shopAddressHint')}
          onChangeText={(next) => {
            setShopAddress(next);
            afterTyping(() => commitAddress('shopAddress', next));
          }}
          onBlur={() => commitAddress('shopAddress', shopAddress)}
        />
        <Field
          label={t('set.shopAddressKn')}
          value={shopAddressKn}
          onChangeText={(next) => {
            setShopAddressKn(next);
            afterTyping(() => commitAddress('shopAddressKn', next));
          }}
          onBlur={() => commitAddress('shopAddressKn', shopAddressKn)}
        />
        <Field
          label={t('set.shopPhone')}
          value={shopPhone}
          hint={t('set.shopPhoneHint')}
          keyboardType="phone-pad"
          onChangeText={(next) => {
            setShopPhone(next);
            afterTyping(() => commitAddress('shopPhone', next));
          }}
          onBlur={() => commitAddress('shopPhone', shopPhone)}
        />

        {/* Not a ScriptField: a GST number is fifteen Latin characters by definition. */}
        <Field
          label={t('set.gstin')}
          value={gstin}
          onChangeText={setGstin}
          autoCapitalize="characters"
          autoCorrect={false}
          hint={checkGstin(gstin).warning ?? t('set.gstinHint')}
          onBlur={() => {
            const checked = checkGstin(gstin);
            setGstin(checked.value);
            setError(null);
            // Saved warning or not: a number the shop insists on is the shop's business.
            if (checked.value !== (shop.settings.gstin ?? '')) {
              void save({ gstin: checked.value }, 'set.savedGstin');
            }
          }}
        />

        {/* Directly under the number it governs. A shop may hold a GST number and not want it
            on every slip. */}
        <View style={styles.switchRow}>
          <Switch
            value={shop.settings.showGstin !== false}
            onValueChange={(v) => void save({ showGstin: v }, 'set.savedGstinShown')}
            trackColor={{ true: C.accent, false: C.line }}
          />
          <View style={{ flex: 1 }}>
            <Text style={styles.switchLabel}>{t('set.showGstin')}</Text>
            <Text style={styles.hint}>{t('set.showGstinHint')}</Text>
          </View>
        </View>

        <View style={styles.switchRow}>
          <Switch
            value={shop.settings.showRate}
            onValueChange={(v) => void save({ showRate: v }, 'set.savedRate')}
            trackColor={{ true: C.accent, false: C.line }}
          />
          <View style={{ flex: 1 }}>
            <Text style={styles.switchLabel}>{t('set.showRate')}</Text>
            <Text style={styles.hint}>{t('set.showRateHint')}</Text>
          </View>
        </View>

        <View style={styles.switchRow}>
          <Switch
            value={receiptStyleOf(shop.settings) === 'compact'}
            onValueChange={(v) => void save({ receiptStyle: v ? 'compact' : 'normal' }, 'set.savedReceiptStyle')}
            trackColor={{ true: C.accent, false: C.line }}
          />
          <View style={{ flex: 1 }}>
            <Text style={styles.switchLabel}>{t('set.receiptStyle')}</Text>
            <Text style={styles.hint}>{t('set.receiptStyleHint')}</Text>
          </View>
        </View>

        {/* The paper's language, apart from the app's: the screens can be English, the slip Kannada. */}
        <View style={styles.switchRow}>
          <Switch
            value={receiptLangOf(shop.settings) === 'kn'}
            onValueChange={(v) => void save({ receiptKannada: v }, 'set.savedReceiptKannada')}
            trackColor={{ true: C.accent, false: C.line }}
          />
          <View style={{ flex: 1 }}>
            <Text style={styles.switchLabel}>{t('set.receiptKannada')}</Text>
            <Text style={styles.hint}>{t('set.receiptKannadaHint')}</Text>
          </View>
        </View>
      </Card>

      <Card style={styles.card}>
        <SectionTitle>{t('set.languageSection')}</SectionTitle>
        <Text style={styles.label}>{t('set.language')}</Text>
        <Choice<Lang>
          options={LANGS.map((code) => ({ key: code, label: code === 'kn' ? t('set.langKn') : t('set.langEn') }))}
          value={shop.settings.language}
          onChange={(next) => void save({ language: next }, 'set.savedLanguage')}
        />
        <Text style={styles.hint}>{t('set.languageNote')}</Text>
      </Card>

      <Card style={styles.card}>
        <SectionTitle>{t('set.paperSection')}</SectionTitle>
        <Text style={styles.label}>{t('set.rollWidth')}</Text>
        <Choice<PaperKey>
          options={PAPER_KEYS.map((key) => ({ key, label: PAPERS[key].label }))}
          value={shop.settings.paper}
          onChange={(next) => void save({ paper: next }, 'set.savedPaper')}
        />
        <Text style={styles.hint}>{t('set.paperNote', { mm: paper.printableMm, dots: paper.dots })}</Text>
        <Text style={styles.label}>{t('set.printSpeed')}</Text>
        <Choice<PrintSpeed>
          options={PRINT_SPEEDS.map((key) => ({ key, label: key === 'safe' ? t('set.printSpeedSafe') : key === 'normal' ? t('set.printSpeedNormal') : t('set.printSpeedFast') }))}
          value={printSpeedOf(shop.settings)}
          onChange={(next) => void save({ printSpeed: next }, 'set.savedPrintSpeed')}
        />
        <Text style={styles.hint}>{t('set.printSpeedNote')}</Text>
      </Card>

      {/* Billing's own now; it used to live in the stock app's settings. */}
      <Card style={styles.card}>
        <SectionTitle>{t('set.roundSection')}</SectionTitle>
        <Choice<string>
          options={ROUND_STEPS.map((step) => ({
            key: String(step),
            label: step === 0 ? t('set.roundNone') : t('set.roundTo', { n: step }),
          }))}
          value={String(shop.settings.roundTo ?? 0)}
          onChange={(next) => void save({ roundTo: Number(next) }, 'set.savedRound')}
        />
        <Text style={styles.hint}>{t('set.roundNote')}</Text>
      </Card>

      <Card style={styles.card}>
        <SectionTitle>{t('set.customersSection')}</SectionTitle>
        <Field
          label={t('set.quietDays')}
          value={quiet}
          keyboardType="number-pad"
          onChangeText={setQuiet}
          onBlur={() => {
            const parsed = parseQuietDays(quiet);
            if (!parsed.ok) {
              setError(parsed.error);
              setQuiet(String(shop.settings.inactiveAfterDays));
              return;
            }
            setError(null);
            if (parsed.value !== shop.settings.inactiveAfterDays) {
              void save({ inactiveAfterDays: parsed.value }, 'set.savedQuiet');
            }
          }}
          hint={t('set.quietNote')}
        />
      </Card>

      <Card style={styles.card}>
        <SectionTitle>{t('set.printerSection')}</SectionTitle>
        <Text style={styles.printerName}>{printer.printer?.name ?? t('set.printerNone')}</Text>
        {printer.printer ? <Text style={styles.hint}>{printer.printer.address}</Text> : null}
        {!printer.available ? <Text style={styles.warn}>{t('set.modeSerialUnavailable')}</Text> : null}
        <Text style={styles.hint}>
          Pair the printer in the phone&apos;s own Bluetooth settings first, then pick it here. This app
          talks Bluetooth Classic directly, which is what most portable thermal printers use — no
          RawBT and no computer in between.
        </Text>
        <View style={styles.row}>
          <Button
            label={scanning ? t('cust.looking') : t('set.connectPrinter')}
            tone="plain"
            disabled={scanning}
            style={{ flex: 1 }}
            onPress={() =>
              void guard(async () => {
                setScanning(true);
                try {
                  const found = await printer.listPrinters();
                  if (found.length === 0) throw new Error('No paired Bluetooth devices found.');
                  setPicker(found);
                } finally {
                  setScanning(false);
                }
              })
            }
          />
          <Button
            label={printer.busy ? t('bill.printing') : t('set.testPrint')}
            disabled={printer.busy || !printer.printer}
            style={{ flex: 1 }}
            onPress={() =>
              void guard(() => printer.printBill({ ...TEST_BILL, at: new Date().toISOString() }, shop.settings))
            }
          />
        </View>
        <Text style={styles.hint}>{t('set.testPrintNote')}</Text>

        {/* Build 110: when this tablet lets the printer go, so another app can print on it. */}
        <View style={{ height: 10 }} />
        <Text style={styles.label}>{t('set.letGo')}</Text>
        <Choice<LetGoMode>
          options={LET_GO_MODES.map((mode) => ({ key: mode, label: letGoWords[mode].label }))}
          value={printer.letGo}
          onChange={printer.setLetGo}
        />
        {LET_GO_MODES.map((mode) => (
          <Text key={mode} style={[styles.hint, mode === printer.letGo && styles.hintOn]}>
            {letGoWords[mode].label + ': ' + letGoWords[mode].hint}
          </Text>
        ))}
      </Card>

      <Card style={styles.card}>
        <SectionTitle>{t('set.deviceSection')}</SectionTitle>
        {/* First in the card (build 117): under the diagnostics the shop never found it. */}
        <QuoteOnlySwitch />
        <Text style={styles.hint}>{shop.serverUrl}</Text>

        {/* Diagnostics, not interface copy: left in English on purpose, since "window 1152 x 720"
            has no useful Kannada and the dictionary should not have to carry it. */}
        <Text style={styles.probe}>app {version} · build {build} · update {updateId}</Text>
        <Text style={styles.probe}>window {size(win.width, win.height)}</Text>
        <Text style={styles.probe}>screen {size(screen.width, screen.height)}</Text>
        <Text style={styles.probe}>
          insets top {Math.round(insets.top)} · bottom {Math.round(insets.bottom)}
        </Text>
        {/* The two apart is the whole question when the tab bar sits off the bottom edge: `live`
            follows the window, including while a dialog is up, and `held` is what the layout is
            actually drawn against. Equal means the holding is not hiding anything. */}
        <Text style={styles.probe}>
          held top {edges.top} · bottom {edges.bottom}
        </Text>

        {hasWebPenSwitch() ? <WebPenSwitch /> : null}
        <PenStripSwitch />

        <View style={{ height: 10 }} />
        {shop.person ? (
          <Text style={styles.hint}>{t('login.signedInAs', { name: shop.person.name })}</Text>
        ) : null}
        <Button label={t('login.switchUser')} tone="plain" onPress={shop.switchUser} />
        <View style={{ height: 8 }} />
        <Button label={t('set.signOut')} tone="plain" onPress={shop.signOut} />
        <View style={{ height: 8 }} />
        <Button label={t('set.changeServer')} tone="plain" onPress={() => setConfirmServer(true)} />
        <Text style={styles.hint}>{t('set.changeServerHint')}</Text>
      </Card>

      {/* Stock's settings live in stock (no copy here): each opens its page in the Stock tab. */}
      {shop.stockOn ? (
        <Card style={styles.card}>
          <SectionTitle>{t('set.stockSection')}</SectionTitle>
          <Text style={styles.hint}>{t('set.stockSectionNote')}</Text>
          <View style={{ height: 10 }} />
          <View style={styles.wrapRow}>
            {STOCK_SETTINGS_PAGES.map((p) => (
              <Button key={p.path} label={t(p.label)} tone="plain" onPress={() => openStockAt(p.path)} />
            ))}
          </View>
        </Card>
      ) : null}

      {/* Last on the screen, and the only part of it that destroys anything. */}
      <Card style={styles.dangerCard}>
        <SectionTitle>{t('set.dangerSection')}</SectionTitle>
        <Text style={styles.hint}>{t('set.dangerNote')}</Text>
        <Text style={styles.hint}>{t('set.wholeNote')}</Text>
        <View style={{ height: 10 }} />

        <Button
          label={busy === 'backup' ? t('set.backingUp') : t('set.backup')}
          tone="plain"
          disabled={busy !== null}
          onPress={() => void takeBackup()}
        />
        {backedUp ? <Notice>{billingOnly ? t('set.backupBillingOnly') : t('set.backupSaved')}</Notice> : null}
        {erased ? <Notice>{erased === 'bills' ? t('set.erasedBills') : t('set.erased')}</Notice> : null}
        {erased && erasedStock ? <Notice>{erasedStock === 'stock' ? t('set.erasedStockKept') : t('set.erasedStockAll')}</Notice> : null}

        <View style={{ height: 10 }} />
        {/*
          * Only there once the backup is taken, which erasing needs anyway. A password box on
          * the screen -- even this one, on a tab kept mounted out of sight -- makes Android 15
          * black out the whole app while the screen is shared in a video call.
          */}
        {backedUp ? (
          <Field
            label={t('set.erasePassword')}
            value={resetPw}
            secureTextEntry
            keyboardType="number-pad"
            autoCapitalize="none"
            onChangeText={setResetPw}
          />
        ) : null}
        <Field
          label={t('set.eraseConfirmLabel')}
          value={resetWord}
          autoCapitalize="characters"
          autoCorrect={false}
          onChangeText={setResetWord}
        />

        {/* Stock's half of the erase, when stock is linked: all of it, or the stock with the items kept. */}
        {shop.stockOn ? (
          <>
            <Text style={styles.label}>{t('set.eraseStockLabel')}</Text>
            <Choice<StockEraseMode>
              options={[
                { key: 'everything', label: t('set.eraseStockAll') },
                { key: 'stock', label: t('set.eraseStockKeepItems') },
              ]}
              value={stockMode}
              onChange={setStockMode}
            />
            <Text style={styles.hint}>{t('set.eraseStockHint')}</Text>
            <View style={{ height: 10 }} />
          </>
        ) : null}

        {/* Three things have to be true: the backup taken in this sitting, the password given,
            and the word typed exactly. */}
        <Button
          label={busy === 'erase' ? t('set.erasing') : t('set.eraseAll')}
          tone="danger"
          disabled={busy !== null || !backedUp || !resetPw || resetWord !== ERASE_WORD}
          onPress={() => void eraseEverything(false)}
        />

        {/* The same backup, password and word cover both; only what is spared differs. */}
        <View style={{ height: 8 }} />
        <Button
          label={busy === 'erase' ? t('set.erasing') : t('set.eraseBills')}
          tone="danger"
          disabled={busy !== null || !backedUp || !resetPw || resetWord !== ERASE_WORD}
          onPress={() => void eraseEverything(true)}
        />
        <Text style={styles.hint}>{t('set.eraseBillsHint')}</Text>
        {!backedUp ? <Text style={styles.hint}>{t('set.eraseNeedsBackup')}</Text> : null}
        {/* Under the button that caused it, which is where the eye already is. */}
        {dangerError ? <ErrorText>{dangerError}</ErrorText> : null}
      </Card>

      {/* The way back from the card above: a backup file put back exactly as it was. */}
      <Card style={styles.card}>
        <SectionTitle>{t('set.restoreTitle')}</SectionTitle>
        <Text style={styles.hint}>{t('set.restoreNote')}</Text>
        <View style={{ height: 10 }} />
        {restored ? (
          <>
            {/* Each half said on its own, so a file with one half never reads as the whole shop. */}
            {restored.billing ? (
              <Notice>{t('set.restored', { bills: restored.billing.bills, customers: restored.billing.customers, next: restored.billing.next })}</Notice>
            ) : <Notice>{t('set.restoredBillingSkipped')}</Notice>}
            {restored.stock ? (
              <Notice>{t('set.restoredStock', { items: restored.stock.items, places: restored.stock.places, people: restored.stock.people })}</Notice>
            ) : <Notice>{t('set.restoredStockSkipped')}</Notice>}
            {restored.billing?.safety ? (
              <Button label={t('set.safetyBackup')} tone="plain" onPress={() => void shareSafety(restored.billing!.safety!)} />
            ) : null}
            <View style={{ height: 10 }} />
          </>
        ) : null}

        <BackupPicker
          label={t('set.restorePick')}
          disabled={restoring}
          onPicked={pickedRestoreFile}
          onError={() => setRestoreError(t('set.restoreBadFile'))}
        />
        {restoreFile ? <Text style={styles.hint}>{t('set.restoreFile', { name: restoreFile.name })}</Text> : null}
        <View style={{ height: 10 }} />
        {/* The password box only once a file is chosen, for the same screen-sharing reason as the
            erase card's. */}
        {restoreFile ? (
          <Field
            label={t('set.erasePassword')}
            value={restorePw}
            secureTextEntry
            keyboardType="number-pad"
            autoCapitalize="none"
            onChangeText={setRestorePw}
          />
        ) : null}
        <Field
          label={t('set.restoreConfirmLabel')}
          value={restoreWord}
          autoCapitalize="characters"
          autoCorrect={false}
          onChangeText={setRestoreWord}
        />
        <Button
          label={restoring ? t('set.restoring') : t('set.restoreButton')}
          tone="danger"
          disabled={restoring || !restoreFile || !restorePw || restoreWord !== RESTORE_WORD}
          onPress={() => void restoreBackup()}
        />
        {restoreError ? <ErrorText>{restoreError}</ErrorText> : null}
      </Card>

      <Dialog
        visible={confirmServer}
        title={t('set.changeServer')}
        onClose={() => setConfirmServer(false)}
        footer={
          <>
            <Button label={t('common.cancel')} tone="plain" onPress={() => setConfirmServer(false)} style={{ flex: 1 }} />
            <Button
              label={t('set.changeServer')}
              onPress={() => {
                setConfirmServer(false);
                shop.forgetServer();
              }}
              style={{ flex: 1 }}
            />
          </>
        }
      >
        <Text style={styles.hint}>{t('set.changeServerHint')}</Text>
      </Dialog>

      <Dialog
        visible={picker != null}
        title={t('set.connectPrinter')}
        onClose={() => setPicker(null)}
        footer={<Button label={t('common.cancel')} tone="plain" onPress={() => setPicker(null)} style={{ flex: 1 }} />}
      >
        {(picker ?? []).map((d) => (
          <Pressable
            key={d.address}
            style={styles.device}
            onPress={() => {
              void printer.choosePrinter(d);
              setPicker(null);
            }}
          >
            <Text style={styles.deviceName}>{d.name}</Text>
            <Text style={styles.hint}>{d.address}</Text>
          </Pressable>
        ))}
      </Dialog>
    </ScrollView>
  );
}

/**
 * The pen in the Stock tab (build 100): left to the stock page (off, the default) or Android's own
 * handwriting forced over it, as builds 69-99 did. For a tablet where one of the two writes better.
 */
function WebPenSwitch() {
  const t = useShop().t;
  const [on, setOn] = useState(false);
  useEffect(() => { void readWebPen().then(setOn); }, []);
  return (
    <View style={styles.switchRow}>
      <Switch
        value={on}
        onValueChange={(v) => { setOn(v); void setWebPen(v); }}
        trackColor={{ true: C.accent, false: C.line }}
      />
      <View style={{ flex: 1 }}>
        <Text style={styles.switchLabel}>{t('set.webPen')}</Text>
        <Text style={styles.hint}>{t('set.webPenHint')}</Text>
      </View>
    </View>
  );
}

/** Every bill from this device is a quotation (build 115): a device that only makes estimates. */
function QuoteOnlySwitch() {
  const shop = useShop();
  const t = shop.t;
  return (
    <View style={styles.switchRow}>
      <Switch
        value={shop.quoteOnly}
        onValueChange={(v) => shop.setQuoteOnly(v)}
        trackColor={{ true: C.accent, false: C.line }}
      />
      <View style={{ flex: 1 }}>
        <Text style={styles.switchLabel}>{'📄 ' + t('set.quoteOnly')}</Text>
        <Text style={styles.hint}>{t('set.quoteOnlyHint')}</Text>
      </View>
    </View>
  );
}

/**
 * The writing strip over the Stock tab (build 105: off unless switched on here). Off, the box being
 * typed in stays above the keyboard.
 */
function PenStripSwitch() {
  const t = useShop().t;
  const [on, setOn] = useState(false);
  useEffect(() => { void readPenStrip().then(setOn); }, []);
  return (
    <View style={styles.switchRow}>
      <Switch
        value={on}
        onValueChange={(v) => { setOn(v); void setPenStrip(v); }}
        trackColor={{ true: C.accent, false: C.line }}
      />
      <View style={{ flex: 1 }}>
        <Text style={styles.switchLabel}>{t('set.penStrip')}</Text>
        <Text style={styles.hint}>{t('set.penStripHint')}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: C.bg },
  content: { padding: 12, paddingBottom: 32, width: '100%', maxWidth: 820, alignSelf: 'center' },
  card: { marginBottom: 12 },
  /* Marked, not hidden: someone looking for it should find it, and someone scrolling past
     should know to stop. */
  dangerCard: { marginBottom: 12, borderWidth: 1, borderColor: C.dangerEdge },
  label: { fontSize: 12, color: C.soft, marginBottom: 6, textTransform: 'uppercase', letterSpacing: 0.6 },
  hint: { fontSize: 12, color: C.soft, lineHeight: 18, marginTop: 4 },
  /** The hint of the choice picked (build 110). */
  hintOn: { color: C.ink },
  probe: { fontSize: 11, color: C.faint, lineHeight: 16, fontVariant: ['tabular-nums'] },
  warn: { fontSize: 12, color: C.danger, lineHeight: 18, marginTop: 4 },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 4 },
  switchLabel: { fontSize: 15, color: C.ink },
  row: { flexDirection: 'row', gap: 10, marginTop: 10 },
  wrapRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  printerName: { fontSize: 16, fontWeight: '700', color: C.ink },
  choiceRow: { flexDirection: 'row', gap: 8 },
  choice: {
    flex: 1, borderWidth: 1, borderColor: C.line, borderRadius: 10, paddingVertical: 12,
    alignItems: 'center', backgroundColor: C.bg,
  },
  choiceOn: { borderColor: C.accent, backgroundColor: C.accentWash },
  choiceText: { color: C.ink, fontSize: 14 },
  choiceTextOn: { fontWeight: '700', color: C.accent },
  device: { borderWidth: 1, borderColor: C.line, borderRadius: 10, padding: 14, marginBottom: 8, backgroundColor: C.card },
  deviceName: { fontSize: 16, fontWeight: '600', color: C.ink },
});
