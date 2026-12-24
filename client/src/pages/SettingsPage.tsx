import { useCallback, useEffect, useRef, useState } from 'react';
import {
  checkFooter,
  checkGstin,
  ERASE_WORD,
  RESTORE_WORD,
  checkShopName,
  LANGS,
  PAPER_KEYS,
  paperProfile,
  PAPERS,
  parseQuietDays,
  ROUND_STEPS,
  type Bill,
  type Lang,
  type PaperKey,
  receiptStyleOf,
  receiptLangOf,
  PRINT_SPEEDS,
  printSpeedOf,
  type PrintSpeed,
} from '@shridhar/shared';
import { ScriptField } from '../components/ScriptField';
import { ApiError, api } from '../lib/api';
import { SERIAL_BAUD_RATES } from '../print';
import { usePrint } from '../lib/usePrint';
import { useShop } from '../lib/useShop';

/** Reproduces the four lines from the shop's paper slip, so a test print checks the whole chain --
 *  Kannada shaping, column alignment and the total -- against a known answer: 1370. */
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

export function SettingsPage() {
  const shop = useShop();
  const t = shop.t;
  const printer = usePrint();
  const [shopName, setShopName] = useState(shop.settings.shopName);
  const [footer, setFooter] = useState(shop.settings.footer);
  const [gstin, setGstin] = useState(shop.settings.gstin ?? '');
  const [shopNameKn, setShopNameKn] = useState(shop.settings.shopNameKn ?? '');
  const [shopAddress, setShopAddress] = useState(shop.settings.shopAddress ?? '');
  const [shopAddressKn, setShopAddressKn] = useState(shop.settings.shopAddressKn ?? '');
  const [shopPhone, setShopPhone] = useState(shop.settings.shopPhone ?? '');
  const [footerKn, setFooterKn] = useState(shop.settings.footerKn ?? '');
  const [inactiveDays, setInactiveDays] = useState(String(shop.settings.inactiveAfterDays));
  const [error, setError] = useState<string | null>(null);
  // The key, not the rendered text: switching to Kannada would otherwise leave the
  // confirmation of that very switch sitting there in English.
  const [saved, setSaved] = useState<Parameters<typeof t>[0] | null>(null);

  // Settings can arrive after this page first renders (the initial load, or another device's edit).
  useEffect(() => {
    setShopName(shop.settings.shopName);
    setFooter(shop.settings.footer);
    setGstin(shop.settings.gstin ?? '');
    setShopNameKn(shop.settings.shopNameKn ?? '');
    setShopAddress(shop.settings.shopAddress ?? '');
    setShopAddressKn(shop.settings.shopAddressKn ?? '');
    setShopPhone(shop.settings.shopPhone ?? '');
    setFooterKn(shop.settings.footerKn ?? '');
    setInactiveDays(String(shop.settings.inactiveAfterDays));
  }, [
    shop.settings.shopName, shop.settings.footer, shop.settings.gstin,
    shop.settings.shopNameKn, shop.settings.footerKn, shop.settings.shopAddress, shop.settings.shopAddressKn, shop.settings.shopPhone, shop.settings.inactiveAfterDays,
  ]);

  const save = async (patch: Parameters<typeof shop.saveSettings>[0], labelKey: Parameters<typeof t>[0]) => {
    setError(null);
    try {
      await shop.saveSettings(patch);
      setSaved(labelKey);
      window.setTimeout(() => setSaved(null), 2000);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  /**
   * Run something once the shopkeeper stops typing.
   *
   * This section has no Save button -- each box saves itself. Blur alone was enough in a browser
   * but not on the tablet, where tapping elsewhere leaves the field focused, so both apps now
   * save on a pause in the typing as well and behave the same way.
   */
  const pending = useRef<number | null>(null);
  const afterTyping = useCallback((fn: () => void) => {
    if (pending.current) window.clearTimeout(pending.current);
    pending.current = window.setTimeout(fn, 900);
  }, []);
  useEffect(() => () => {
    if (pending.current) window.clearTimeout(pending.current);
  }, []);

  /*
   * Two ways into the same save, and they differ on purpose. `typing` is the pause after a
   * keystroke: it saves what is valid and otherwise does nothing, because clearing the box to
   * retype must not put an error on screen and snap the old name back mid-word. Blur is where an
   * invalid value is worth saying so about.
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
   * `backedUp` is deliberately not remembered anywhere: it resets when the page does, so the
   * backup has to be taken in the same sitting as the erase rather than once, months ago.
   */
  const [busy, setBusy] = useState<'backup' | 'erase' | null>(null);
  const [backedUp, setBackedUp] = useState(false);
  /*
   * This section's own failures, shown inside it.
   *
   * The page-wide error sits at the very top of a long page. A refusal from a button at the
   * bottom appeared up there, out of sight, and read as nothing happening at all.
   */
  const [dangerError, setDangerError] = useState<string | null>(null);
  /* Its own message rather than the shared "… saved." one, which would read "the book starts
     again at bill 1. saved." */
  const [erased, setErased] = useState<'all' | 'bills' | null>(null);
  const [resetPw, setResetPw] = useState('');
  const [resetWord, setResetWord] = useState('');

  const takeBackup = async () => {
    setDangerError(null);
    setBusy('backup');
    try {
      const data = await api.backup();
      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'shridhar-backup-' + stamp + '.json';
      a.click();
      URL.revokeObjectURL(url);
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
      await api.eraseAll(resetPw, resetWord, keepCustomers);
      setResetPw('');
      setResetWord('');
      setBackedUp(false);
      // Not reload: the books are gone, so the app has to let go of them rather than fetch them
      // again. Parked bills hold customers of their own, and one of those got written back.
      await shop.forgetEverything();
      setErased(keepCustomers ? 'bills' : 'all');
      window.setTimeout(() => setErased(null), 8000);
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
   * Restoring a backup. The file is read here and only checked to be JSON; the server decides
   * whether it is a backup of this shop. Its own password and word boxes, so nothing typed for
   * the erase above can set this off by accident.
   */
  const [restoreFile, setRestoreFile] = useState<{ name: string; text: string } | null>(null);
  const [restorePw, setRestorePw] = useState('');
  const [restoreWord, setRestoreWord] = useState('');
  const [restoring, setRestoring] = useState(false);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [restored, setRestored] = useState<{ bills: number; customers: number; next: number; safety: string } | null>(null);

  const pickRestoreFile = async (file: File | undefined) => {
    setRestoreError(null);
    setRestored(null);
    setRestoreFile(null);
    if (!file) return;
    try {
      const text = await file.text();
      const parsed: unknown = JSON.parse(text);
      if (parsed == null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
      setRestoreFile({ name: file.name, text });
    } catch {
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
      setRestored({
        bills: out.restored.bills, customers: out.restored.customers,
        next: out.restored.nextBillNo, safety: out.safety.file,
      });
      // Let go of everything this page held and fetch the restored book, settings included.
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

  const downloadSafety = async (file: string) => {
    setRestoreError(null);
    try {
      const data = await api.safetyBackup(file);
      const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'shridhar-' + file;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      setRestoreError(e instanceof Error ? e.message : String(e));
    }
  };

  /** Surfaces a thrown message instead of losing it, for the connect and print buttons. */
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
    <div className="page stack">
      {error ? <p className="error" role="alert">{error}</p> : null}
      {saved ? <p className="notice" role="status">{t('set.saved', { what: t(saved) })}</p> : null}

      <section className="card stack">
        <h2 className="section-title">{t('set.slipSection')}</h2>
        <p className="muted small">{receiptLangOf(shop.settings) === 'kn' ? t('set.slipNoteKn') : t('set.slipNoteEn')}</p>
        <ScriptField
          id="s-name"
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
          id="s-footer"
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
        <div className="field">
          <label htmlFor="s-name-kn">{t('set.shopNameKn')}</label>
          <input
            id="s-name-kn"
            className="input"
            value={shopNameKn}
            onChange={(e) => {
              const next = e.target.value;
              setShopNameKn(next);
              afterTyping(() => commitShopNameKn(next));
            }}
            onBlur={() => commitShopNameKn(shopNameKn)}
          />
        </div>
        <div className="field">
          <label htmlFor="s-footer-kn">{t('set.footerKn')}</label>
          <input
            id="s-footer-kn"
            className="input"
            value={footerKn}
            onChange={(e) => {
              const next = e.target.value;
              setFooterKn(next);
              afterTyping(() => commitFooterKn(next));
            }}
            onBlur={() => commitFooterKn(footerKn)}
          />
        </div>

        {/* The address under the shop name, on the slip and the PDF. */}
        <div className="field">
          <label htmlFor="s-address">{t('set.shopAddress')}</label>
          <input
            id="s-address"
            className="input"
            value={shopAddress}
            maxLength={200}
            onChange={(e) => {
              const next = e.target.value;
              setShopAddress(next);
              afterTyping(() => commitAddress('shopAddress', next));
            }}
            onBlur={() => commitAddress('shopAddress', shopAddress)}
          />
          <span className="muted small">{t('set.shopAddressHint')}</span>
        </div>
        <div className="field">
          <label htmlFor="s-address-kn">{t('set.shopAddressKn')}</label>
          <input
            id="s-address-kn"
            className="input"
            value={shopAddressKn}
            maxLength={200}
            onChange={(e) => {
              const next = e.target.value;
              setShopAddressKn(next);
              afterTyping(() => commitAddress('shopAddressKn', next));
            }}
            onBlur={() => commitAddress('shopAddressKn', shopAddressKn)}
          />
        </div>
        <div className="field">
          <label htmlFor="s-phone">{t('set.shopPhone')}</label>
          <input
            id="s-phone"
            className="input"
            inputMode="tel"
            value={shopPhone}
            maxLength={40}
            onChange={(e) => {
              const next = e.target.value;
              setShopPhone(next);
              afterTyping(() => commitAddress('shopPhone', next));
            }}
            onBlur={() => commitAddress('shopPhone', shopPhone)}
          />
          <span className="muted small">{t('set.shopPhoneHint')}</span>
        </div>

        {/* Not a ScriptField: a GST number is fifteen Latin characters by definition. */}
        <div className="field">
          <label htmlFor="s-gstin">{t('set.gstin')}</label>
          <input
            id="s-gstin"
            className="input"
            value={gstin}
            autoCapitalize="characters"
            autoCorrect="off"
            spellCheck={false}
            onChange={(e) => setGstin(e.target.value)}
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
          <p className="muted small">{checkGstin(gstin).warning ?? t('set.gstinHint')}</p>
        </div>
        {/* Directly under the number it governs. A shop may hold a GST number and not want it
            on every slip. */}
        <label className="row" style={{ cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={shop.settings.showGstin !== false}
            onChange={(e) => void save({ showGstin: e.target.checked }, 'set.savedGstinShown')}
            style={{ width: 20, height: 20 }}
          />
          <span className="grow">
            <span style={{ display: 'block' }}>{t('set.showGstin')}</span>
            <span className="muted small">{t('set.showGstinHint')}</span>
          </span>
        </label>
        <label className="row" style={{ cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={shop.settings.showRate}
            onChange={(e) => void save({ showRate: e.target.checked }, 'set.savedRate')}
            style={{ width: 20, height: 20 }}
          />
          <span className="grow">
            <span style={{ display: 'block' }}>{t('set.showRate')}</span>
            <span className="muted small">{t('set.showRateHint')}</span>
          </span>
        </label>
        <label className="row" style={{ cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={receiptStyleOf(shop.settings) === 'compact'}
            onChange={(e) => void save({ receiptStyle: e.target.checked ? 'compact' : 'normal' }, 'set.savedReceiptStyle')}
            style={{ width: 20, height: 20 }}
          />
          <span className="grow">
            <span style={{ display: 'block' }}>{t('set.receiptStyle')}</span>
            <span className="muted small">{t('set.receiptStyleHint')}</span>
          </span>
        </label>
        {/* The paper's language, apart from the app's: the screens can be English, the slip Kannada. */}
        <label className="row" style={{ cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={receiptLangOf(shop.settings) === 'kn'}
            onChange={(e) => void save({ receiptKannada: e.target.checked }, 'set.savedReceiptKannada')}
            style={{ width: 20, height: 20 }}
          />
          <span className="grow">
            <span style={{ display: 'block' }}>{t('set.receiptKannada')}</span>
            <span className="muted small">{t('set.receiptKannadaHint')}</span>
          </span>
        </label>
      </section>

      <section className="card stack">
        <h2 className="section-title">{t('set.languageSection')}</h2>
        <div className="field">
          <label htmlFor="s-lang">{t('set.language')}</label>
          <select
            id="s-lang"
            className="input"
            value={shop.settings.language}
            onChange={(e) => void save({ language: e.target.value as Lang }, 'set.savedLanguage')}
          >
            {LANGS.map((code) => (
              <option key={code} value={code}>
                {code === 'kn' ? t('set.langKn') : t('set.langEn')}
              </option>
            ))}
          </select>
        </div>
        <p className="muted small" style={{ margin: 0 }}>{t('set.languageNote')}</p>
      </section>

      <section className="card stack">
        <h2 className="section-title">{t('set.paperSection')}</h2>
        <div className="field">
          <label htmlFor="s-paper">{t('set.rollWidth')}</label>
          <select
            id="s-paper"
            className="input"
            value={shop.settings.paper}
            onChange={(e) => void save({ paper: e.target.value as PaperKey }, 'set.savedPaper')}
          >
            {PAPER_KEYS.map((key) => (
              <option key={key} value={key}>{PAPERS[key].label}</option>
            ))}
          </select>
        </div>
        <p className="muted small" style={{ margin: 0 }}>
          {t('set.paperNote', { mm: paper.printableMm, dots: paper.dots })}
        </p>
        <div className="field">
          <label htmlFor="s-print-speed">{t('set.printSpeed')}</label>
          <select
            id="s-print-speed"
            className="input"
            value={printSpeedOf(shop.settings)}
            onChange={(e) => void save({ printSpeed: e.target.value as PrintSpeed }, 'set.savedPrintSpeed')}
          >
            {PRINT_SPEEDS.map((key) => (
              <option key={key} value={key}>{key === 'safe' ? t('set.printSpeedSafe') : key === 'normal' ? t('set.printSpeedNormal') : t('set.printSpeedFast')}</option>
            ))}
          </select>
        </div>
        <p className="muted small" style={{ margin: 0 }}>{t('set.printSpeedNote')}</p>
      </section>

      {/* Billing's own now; it used to live in the stock app's settings. */}
      <section className="card stack">
        <h2 className="section-title">{t('set.roundSection')}</h2>
        <div className="field">
          <select
            id="s-round"
            className="input"
            aria-label={t('set.roundSection')}
            value={String(shop.settings.roundTo ?? 0)}
            onChange={(e) => void save({ roundTo: Number(e.target.value) }, 'set.savedRound')}
          >
            {ROUND_STEPS.map((step) => (
              <option key={step} value={step}>
                {step === 0 ? t('set.roundNone') : t('set.roundTo', { n: step })}
              </option>
            ))}
          </select>
        </div>
        <p className="muted small" style={{ margin: 0 }}>{t('set.roundNote')}</p>
      </section>

      <section className="card stack">
        <h2 className="section-title">{t('set.customersSection')}</h2>
        <div className="field">
          <label htmlFor="s-inactive">{t('set.quietDays')}</label>
          <input
            id="s-inactive"
            className="input"
            inputMode="numeric"
            value={inactiveDays}
            onChange={(e) => setInactiveDays(e.target.value)}
            onBlur={() => {
              const parsed = parseQuietDays(inactiveDays);
              if (!parsed.ok) {
                setError(parsed.error);
                setInactiveDays(String(shop.settings.inactiveAfterDays));
                return;
              }
              setError(null);
              if (parsed.value !== shop.settings.inactiveAfterDays) {
                void save({ inactiveAfterDays: parsed.value }, 'set.savedQuiet');
              }
            }}
          />
        </div>
        <p className="muted small" style={{ margin: 0 }}>
          {t('set.quietNote')}
        </p>
      </section>

      <section className="card stack">
        <h2 className="section-title">{t('set.printerSection')}</h2>

        <div className="stack">
          <label className="row" style={{ cursor: 'pointer', alignItems: 'flex-start' }}>
            <input
              type="radio"
              name="printMode"
              checked={printer.mode === 'system'}
              onChange={() => printer.setMode('system')}
              style={{ width: 18, height: 18, marginTop: 3 }}
            />
            <span className="grow">
              <span style={{ display: 'block', fontWeight: 600 }}>{t('set.modeSystem')}</span>
              <span className="muted small">{t('set.modeSystemHint')}</span>
            </span>
          </label>

          <label className="row" style={{ cursor: 'pointer', alignItems: 'flex-start' }}>
            <input
              type="radio"
              name="printMode"
              checked={printer.mode === 'serial'}
              onChange={() => printer.setMode('serial')}
              disabled={!printer.serialAvailable}
              style={{ width: 18, height: 18, marginTop: 3 }}
            />
            <span className="grow">
              <span style={{ display: 'block', fontWeight: 600 }}>{t('set.modeSerial')}</span>
              <span className="muted small">
                {printer.serialAvailable ? t('set.modeSerialHint') : t('set.modeSerialUnavailable')}
              </span>
            </span>
          </label>

          <label className="row" style={{ cursor: 'pointer', alignItems: 'flex-start' }}>
            <input
              type="radio"
              name="printMode"
              checked={printer.mode === 'bluetooth'}
              onChange={() => printer.setMode('bluetooth')}
              disabled={!printer.bluetoothAvailable}
              style={{ width: 18, height: 18, marginTop: 3 }}
            />
            <span className="grow">
              <span style={{ display: 'block', fontWeight: 600 }}>{t('set.modeBle')}</span>
              <span className="muted small">
                {printer.bluetoothAvailable ? t('set.modeBleHint') : t('set.modeBleUnavailable')}
              </span>
            </span>
          </label>
        </div>

        {printer.mode === 'serial' ? (
          <div className="stack" style={{ borderTop: '1px solid var(--line)', paddingTop: 12 }}>
            <p className="small" style={{ margin: 0 }}>
              {printer.serialPrinter ? t('set.portConnected', { name: printer.serialPrinter }) : t('set.portNone')}
            </p>
            <div className="field">
              <label htmlFor="s-baud">{t('set.baud')}</label>
              <select
                id="s-baud"
                className="input"
                value={printer.baudRate}
                onChange={(e) => printer.setBaudRate(Number(e.target.value))}
              >
                {SERIAL_BAUD_RATES.map((rate) => (
                  <option key={rate} value={rate}>{rate}</option>
                ))}
              </select>
            </div>
            <p className="muted small" style={{ margin: 0 }}>
              {t('set.baudNote')}
            </p>
            <button className="btn plain" onClick={() => void guard(printer.connectSerial)}>
              {printer.serialPrinter ? t('set.chooseOtherPort') : t('set.choosePort')}
            </button>
          </div>
        ) : null}

        {printer.mode === 'bluetooth' ? (
          <div className="stack" style={{ borderTop: '1px solid var(--line)', paddingTop: 12 }}>
            <p className="small" style={{ margin: 0 }}>
              {printer.bluetoothPrinter ? t('set.portConnected', { name: printer.bluetoothPrinter }) : t('set.printerNone')}
            </p>
            <button className="btn plain" onClick={() => void guard(printer.connectBluetooth)}>
              {printer.bluetoothPrinter ? t('set.connectOther') : t('set.connectPrinter')}
            </button>
          </div>
        ) : null}

        <button
          className="btn"
          onClick={() => void guard(() => printer.printBill({ ...TEST_BILL, at: new Date().toISOString() }, shop.settings))}
          disabled={printer.busy}
        >
          {printer.busy ? t('bill.printing') : t('set.testPrint')}
        </button>
        <p className="muted small" style={{ margin: 0 }}>
          {t('set.testPrintNote')}
        </p>
      </section>

      <section className="card stack">
        <h2 className="section-title">{t('set.deviceSection')}</h2>
        {/* A computer that only makes estimates (build 115): every bill on it is a quotation. */}
        <label className="row" style={{ cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={shop.quoteOnly}
            onChange={(e) => shop.setQuoteOnly(e.target.checked)}
            style={{ width: 20, height: 20 }}
          />
          <span className="grow">
            <span style={{ display: 'block' }}>📄 {t('set.quoteOnly')}</span>
            <span className="muted small">{t('set.quoteOnlyHint')}</span>
          </span>
        </label>
        <button className="btn plain" onClick={shop.signOut}>{t('set.signOut')}</button>
      </section>

      {/* Last on the page, and the only section that destroys anything. */}
      <section className="card stack danger-zone">
        <h2 className="section-title">{t('set.dangerSection')}</h2>
        <p className="muted small" style={{ margin: 0 }}>{t('set.dangerNote')}</p>

        <button className="btn plain" disabled={busy !== null} onClick={() => void takeBackup()}>
          {busy === 'backup' ? t('set.backingUp') : t('set.backup')}
        </button>
        {backedUp ? <p className="notice" role="status">{t('set.backupSaved')}</p> : null}
        {erased ? (
          <p className="notice" role="status">
            {erased === 'bills' ? t('set.erasedBills') : t('set.erased')}
          </p>
        ) : null}

        <div className="field">
          <label htmlFor="s-reset-pw">{t('set.erasePassword')}</label>
          <input
            id="s-reset-pw"
            className="input"
            type="password"
            autoComplete="off"
            value={resetPw}
            onChange={(e) => setResetPw(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="s-reset-word">{t('set.eraseConfirmLabel')}</label>
          <input
            id="s-reset-word"
            className="input"
            autoComplete="off"
            value={resetWord}
            onChange={(e) => setResetWord(e.target.value)}
          />
        </div>

        {/*
         * Three things have to be true, and the button says which one is missing rather than
         * sitting there greyed out with no explanation: the backup taken, the password given,
         * and the word typed exactly.
         */}
        <button
          className="btn danger"
          disabled={busy !== null || !backedUp || !resetPw || resetWord !== ERASE_WORD}
          onClick={() => void eraseEverything(false)}
        >
          {busy === 'erase' ? t('set.erasing') : t('set.eraseAll')}
        </button>

        {/* The same backup, password and word cover both; only what is spared differs. */}
        <button
          className="btn danger"
          disabled={busy !== null || !backedUp || !resetPw || resetWord !== ERASE_WORD}
          onClick={() => void eraseEverything(true)}
        >
          {busy === 'erase' ? t('set.erasing') : t('set.eraseBills')}
        </button>
        <p className="muted small" style={{ margin: 0 }}>{t('set.eraseBillsHint')}</p>
        {!backedUp ? <p className="muted small" style={{ margin: 0 }}>{t('set.eraseNeedsBackup')}</p> : null}
        {/* Under the button that caused it, which is where the eye already is. */}
        {dangerError ? <p className="error" role="alert">{dangerError}</p> : null}
      </section>

      {/* The way back from the section above: a backup file put back exactly as it was. */}
      <section className="card stack danger-zone">
        <h2 className="section-title">{t('set.restoreTitle')}</h2>
        <p className="muted small" style={{ margin: 0 }}>{t('set.restoreNote')}</p>
        {restored ? (
          <>
            <p className="notice" role="status">
              {t('set.restored', { bills: restored.bills, customers: restored.customers, next: restored.next })}
            </p>
            <button className="btn plain" onClick={() => void downloadSafety(restored.safety)}>
              {t('set.safetyBackup')}
            </button>
          </>
        ) : null}

        <div className="field">
          <label htmlFor="s-restore-file">{t('set.restorePick')}</label>
          <input
            id="s-restore-file"
            className="input"
            type="file"
            accept=".json,application/json"
            disabled={restoring}
            onChange={(e) => void pickRestoreFile(e.target.files?.[0])}
          />
          {restoreFile ? <p className="muted small" style={{ margin: 0 }}>{t('set.restoreFile', { name: restoreFile.name })}</p> : null}
        </div>
        <div className="field">
          <label htmlFor="s-restore-pw">{t('set.erasePassword')}</label>
          <input
            id="s-restore-pw"
            className="input"
            type="password"
            autoComplete="off"
            value={restorePw}
            onChange={(e) => setRestorePw(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="s-restore-word">{t('set.restoreConfirmLabel')}</label>
          <input
            id="s-restore-word"
            className="input"
            autoComplete="off"
            value={restoreWord}
            onChange={(e) => setRestoreWord(e.target.value)}
          />
        </div>
        <button
          className="btn danger"
          disabled={restoring || !restoreFile || !restorePw || restoreWord !== RESTORE_WORD}
          onClick={() => void restoreBackup()}
        >
          {restoring ? t('set.restoring') : t('set.restoreButton')}
        </button>
        {restoreError ? <p className="error" role="alert">{restoreError}</p> : null}
      </section>
    </div>
  );
}
