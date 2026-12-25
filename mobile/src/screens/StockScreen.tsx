import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, AppState, BackHandler, Linking, PermissionsAndroid, Platform, Pressable, StyleSheet, Text, TextInput, View,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants from 'expo-constants';
import * as FileSystem from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import { markStockSignOut, stockSignOutPending } from '../lib/api';
import { msSinceStylus, refreshHandwriting } from '../lib/native';
import { onPenStripChange, onWebPenChange, readPenStrip } from '../lib/webPen';
import { useShop } from '../lib/useShop';
import { usePrint } from '../lib/usePrint';
import { checkLabel, type BarcodeLabel } from '../print/labels';
import { onOpenStock, takePendingStockPath } from '../lib/stockNav';
import {
  HEALTH_PROBE_EVERY_MS, HEALTH_PROBE_TIMEOUT_MS, healthUrl, movedAddress, reconnectDelayMs, reloadTarget, stockFirstLoad, stockPagePath,
  readLabelRoll,
} from '@shridhar/shared';
import { C, R, TYPE } from '../theme';

/*
 * The stock app, opened as the website it is.
 *
 * Billing and stock are two separate programs, kept apart at the shop's asking: none of stock's
 * code lives in this folder. This screen is a browser window onto the stock server, so the
 * counter can reach both from one app. Stock has its own sign-in, remembered inside the window.
 *
 * A person who signed in by phone and PIN brings a stock session with them; the window's first
 * load carries it as `#token=`, which the stock site signs in with, so the Stock tab opens
 * already signed in. After "Switch user" with no new session (the shop PIN), the window's first
 * load drops the last person's stored session instead.
 */

/*
 * Build 77, one sign-in: the window always opens with the session the app saved (`#token=`), and
 * the stock site's own saved session is forgotten only on the first load after Sign out or Switch
 * user -- never on a normal cold start (shared/src/session.ts stockFirstLoad).
 */
/** Forgets the stock site's saved session. Only ever on the first load after a sign-out or switch. */
const FORGET_STOCK_SESSION = `
try { localStorage.removeItem('stock.token'); } catch (e) {}
true;
`;

const STOCK_KEY = 'shridhar.stockUrl';
/** Set once the build-116 address move has been asked (`movedAddress`). */
const STOCK_MOVED_KEY = 'shridhar.stockMoved';

/*
 * After a shop-PIN sign-in the app has no stock session of its own, and the stock site's sign-in
 * lives only in the WebView's storage, which Android may not have written out when the app is
 * closed from recents. So the window reports its session to the app, which keeps it with billing's
 * and hands it back as `#token=` on every later start.
 */
const REPORT_SESSION = `
(function () {
  if (window.__stockSession) return;
  window.__stockSession = true;
  var last = '';
  function report() {
    try {
      var t = localStorage.getItem('stock.token') || '';
      if (t && t !== last) {
        last = t;
        window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'session', token: t }));
      }
    } catch (e) {}
  }
  report();
  setInterval(report, 3000);
})();
true;
`;

function shippedStockUrl(): string {
  const extra = (Constants.expoConfig?.extra ?? {}) as { stockUrl?: string };
  return extra.stockUrl ?? '';
}

/** The saved stock address; once per device (build 116), one an earlier build shipped moves to today's. */
async function savedStockUrl(): Promise<string | null> {
  const pairs = await AsyncStorage.multiGet([STOCK_KEY, STOCK_MOVED_KEY]);
  const saved = pairs[0]?.[1] ?? null;
  if (pairs[1]?.[1]) return saved;
  const extra = (Constants.expoConfig?.extra ?? {}) as { retiredStockUrls?: unknown };
  const moved = movedAddress(saved, extra.retiredStockUrls, shippedStockUrl());
  if (moved) await AsyncStorage.setItem(STOCK_KEY, moved);
  await AsyncStorage.setItem(STOCK_MOVED_KEY, '1');
  return moved ?? saved;
}

/*
 * One sign-in for the whole app. The stock site, inside this window, never shows its own sign-in:
 * when it has no session (none handed over, or it ran out, or a PIN changed) it posts
 * 'need-session', and the app answers with a fresh one from billing's server through this event.
 */
const giveSession = (token: string, origin: string) => `
try {
  if (location.origin === ${JSON.stringify(origin)}) {
    window.dispatchEvent(new CustomEvent('stock-session', { detail: { token: ${JSON.stringify(token)} } }));
  }
} catch (e) {}
true;
`;

/*
 * The window can end up on pages that are not the stock site (a link a person follows, a map, a
 * WhatsApp web page). Only the stock site's own pages may talk to the app: anything else asking
 * for a session would be handed a working stock sign-in, and could sign the whole app out. So
 * every message is checked against the stock address's origin (scheme, host and port), and the
 * session is only ever dispatched into a page still on that origin when it arrives.
 *
 * Done with a pattern rather than `new URL()`, which React Native only partly implements.
 */
export function originOf(address: string): string {
  const m = /^(https?):\/\/([^/?#]+)/i.exec(address.trim());
  if (!m || !m[1] || !m[2]) return '';
  const scheme = m[1].toLowerCase();
  let host = m[2].toLowerCase().replace(/^[^@]*@/, '');
  if ((scheme === 'https' && host.endsWith(':443')) || (scheme === 'http' && host.endsWith(':80'))) {
    host = host.replace(/:\d+$/, '');
  }
  return scheme + '://' + host;
}

/** Goes to a stock page inside the site itself (its router hears popstate), no reload. */
const goTo = (path: string) => `
try {
  if (location.pathname !== ${JSON.stringify(path)}) {
    history.pushState(null, '', ${JSON.stringify(path)});
    window.dispatchEvent(new PopStateEvent('popstate'));
  }
} catch (e) { location.assign(${JSON.stringify(path)}); }
true;
`;

/*
 * The stock site saves Excel and CSV files through blob links, which an Android WebView drops on
 * the floor. This hands each one to the app instead, which saves it and opens the share sheet.
 */
const CATCH_DOWNLOADS = `
(function () {
  if (window.__stockDownloads) return;
  window.__stockDownloads = true;
  var click = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    var href = this.href || '';
    var name = this.getAttribute('download');
    if (name && href.indexOf('blob:') === 0) {
      fetch(href).then(function (r) { return r.blob(); }).then(function (blob) {
        var reader = new FileReader();
        reader.onload = function () {
          window.ReactNativeWebView.postMessage(JSON.stringify({
            type: 'download', name: name, mime: blob.type || 'application/octet-stream',
            data: String(reader.result).replace(/^data:[^,]*,/, ''),
          }));
        };
        reader.readAsDataURL(blob);
      });
      return;
    }
    return click.call(this);
  };
})();
true;
`;

/*
 * A page that puts the cursor in a box as it loads would raise the keyboard over billing while
 * this window is loading hidden. Loaded hidden, nothing on it keeps the focus.
 */
/*
 * Build 79: the S Pen would not write in stock's boxes until Billing and back, because the window
 * was laid out hidden. The page remembers the last box that had the cursor (focusin), and when the
 * tab comes to the front again that box gets the cursor back.
 */
const TRACK_FOCUS = `
(function () {
  if (window.__stockFocus) return;
  window.__stockFocus = true;
  document.addEventListener('focusin', function (e) {
    var el = e.target;
    if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) window.__lastFocus = el;
  }, true);
})();
true;
`;

const REFOCUS = `
try {
  var el = window.__lastFocus;
  if (el && el.isConnected && document.activeElement !== el && el.focus) el.focus();
} catch (e) {}
true;
`;

/*
 * APK 80: when the tablet's network comes back, the page refreshes softly -- stock can listen for
 * 'stock-online' -- and only a page that is itself an error page is fully reloaded.
 */
const ONLINE_REFRESH = `
(function () {
  if (window.__stockOnline) return;
  window.__stockOnline = true;
  window.addEventListener('online', function () {
    try { window.dispatchEvent(new CustomEvent('stock-online')); } catch (e) {}
    try {
      var broken = !document.body || !document.body.children.length ||
        /ERR_|Webpage not available|Error loading page/i.test(document.title + ' ' + (document.body ? document.body.innerText.slice(0, 300) : ''));
      if (broken) location.reload();
    } catch (e) {}
  });
})();
true;
`;

/*
 * Build 105: the box being typed in stays above the keyboard. The tablet's window shrinks when the
 * keyboard opens (adjustResize), and the stock page did not always follow its box up -- it sits in
 * scrolling panels the browser leaves alone. So whenever a box takes the cursor, and whenever the
 * page changes size with one in use, it is brought to the middle of what is left.
 */
const KEEP_IN_VIEW = `
(function () {
  if (window.__appKeep) return;
  window.__appKeep = true;
  var timer = 0;
  function typing(el) {
    if (!el) return false;
    if (el.isContentEditable || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') return true;
    if (el.tagName !== 'INPUT') return false;
    var t = (el.getAttribute('type') || 'text').toLowerCase();
    return ['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file', 'hidden', 'image'].indexOf(t) < 0;
  }
  function keep(delay) {
    clearTimeout(timer);
    timer = setTimeout(function () {
      var el = document.activeElement;
      if (!typing(el)) return;
      var r = el.getBoundingClientRect();
      var h = (window.visualViewport && window.visualViewport.height) || window.innerHeight;
      // Already well inside what shows: left where it is, so the page does not jump at every key.
      if (r.top >= 8 && r.bottom <= h - 8) return;
      try { el.scrollIntoView({ block: 'center', inline: 'nearest' }); } catch (e) { el.scrollIntoView(); }
    }, delay);
  }
  document.addEventListener('focusin', function (e) { if (typing(e.target)) { keep(80); keep(350); } }, true);
  window.addEventListener('resize', function () { keep(120); });
  if (window.visualViewport) window.visualViewport.addEventListener('resize', function () { keep(120); });
})();
true;
`;

/*
 * Build 101: the pen and the stock page's boxes. The S Pen writes in the app's own boxes (Samsung's
 * "S Pen to text" works on them) but not reliably in a web page's. So when a box in the stock page
 * is tapped with the pen, the app shows its own writing strip under the page, filled with that box's
 * text: whatever is written there goes straight into the box, and Done leaves it as if the box had
 * been left (quick edit saves then). Fingers and the keyboard work in the page as before.
 */
const PEN_FIELDS = `
(function () {
  if (window.__appPen) return;
  window.__appPen = true;
  var lastPen = 0, seq = 0, cur = null;
  function post(m) { try { window.ReactNativeWebView.postMessage(JSON.stringify(m)); } catch (e) {} }
  function writable(el) {
    if (!el || el.disabled || el.readOnly) return false;
    if (el.tagName === 'TEXTAREA') return true;
    if (el.tagName !== 'INPUT') return false;
    var t = (el.getAttribute('type') || 'text').toLowerCase();
    return ['text', 'search', 'number', 'tel', 'email', 'url'].indexOf(t) >= 0;
  }
  function label(el) {
    var l = el.getAttribute('aria-label') || el.getAttribute('placeholder') || '';
    if (!l && el.labels && el.labels[0]) l = el.labels[0].innerText || '';
    if (!l) { var f = el.closest('label'); if (f) l = f.innerText || ''; }
    return String(l).replace(/\\s+/g, ' ').trim().slice(0, 60);
  }
  function idOf(el) { if (!el.dataset.appField) el.dataset.appField = String(++seq); return el.dataset.appField; }
  function penNear(e) { if (e.pointerType === 'pen') lastPen = Date.now(); }
  document.addEventListener('pointerdown', penNear, true);
  document.addEventListener('pointerover', penNear, true);
  // Every box that takes text says so (build 102), with whether the page itself saw a pen: on the
  // shop's tablet it never did, so the app decides with its own reading of the pen.
  document.addEventListener('focusin', function (e) {
    var el = e.target;
    if (!writable(el)) return;
    cur = el;
    var mode = el.getAttribute('inputmode') || '';
    post({ type: 'pen-field', id: idOf(el), value: el.value || '', label: label(el), pen: Date.now() - lastPen < 2500,
      numeric: el.type === 'number' || mode === 'decimal' || mode === 'numeric', multiline: el.tagName === 'TEXTAREA' });
  }, true);
  document.addEventListener('input', function (e) {
    if (e.target === cur && !window.__appSetting) post({ type: 'pen-field-value', id: idOf(cur), value: cur.value || '' });
  }, true);
  document.addEventListener('focusout', function (e) {
    if (e.target === cur) post({ type: 'pen-field-out', id: idOf(cur) });
  }, true);
  window.__appSetField = function (id, v) {
    var el = document.querySelector('[data-app-field="' + id + '"]');
    if (!el) return;
    var proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    window.__appSetting = true;
    try {
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    } finally { window.__appSetting = false; }
  };
  window.__appDoneField = function (id) {
    var el = document.querySelector('[data-app-field="' + id + '"]');
    if (!el) return;
    // Left as if by hand, so a page that saves on leaving a box (quick edit) saves. Not a pen tap:
    // the strip must not open again for it.
    lastPen = 0;
    cur = null;
    try { el.focus({ preventScroll: true }); el.blur(); } catch (e) {}
  };
})();
true;
`;

const DROP_FOCUS = `
try { if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); } catch (e) {}
true;
`;

/*
 * One failed load is not "stock is down": a short drop in the shop's internet, or a load made
 * hidden behind billing, used to leave the full error panel up until somebody pressed Try again.
 * Now it tries again by itself -- quietly, after 2, 5 and 10 seconds and then every 15 -- and the
 * full panel only comes up after a minute of failing, and only on screen.
 */
/* APK 80: quicker -- 1 s, 2 s, 4 s, then every 5 s (shared/src/reconnect.ts reconnectDelayMs), and
   a 3 s health probe so it reloads the moment stock answers again. Android's own "Error loading
   page" is never shown (renderError is blank); our overlay says "Connection lost. Trying again…". */
const GIVE_UP_AFTER_MS = 60000;
/** The longest a loading spinner shows (build 64). */
const SPINNER_MAX_MS = 10000;

/**
 * `active` is false while the window is loaded hidden behind billing (App mounts it as soon as
 * an admin is in, so the first tap on Stock is instant). Hidden, it takes no back presses and
 * no focus.
 */
export function StockScreen({ active = true, onOpenSettings }: { active?: boolean; onOpenSettings?: () => void }) {
  const shop = useShop();
  const printer = usePrint();
  const t = shop.t;
  const web = useRef<WebView>(null);
  const [url, setUrl] = useState<string | null>(null);
  /** When the current run of failed loads began; null while stock loads fine. */
  const [failingSince, setFailingSince] = useState<number | null>(null);
  /** A minute of failures: the full panel, with Try again, if the window is on screen. */
  const [gaveUp, setGaveUp] = useState(false);
  const failedThisLoad = useRef(false);
  const attempts = useRef(0);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const failingRef = useRef(false);
  failingRef.current = failingSince !== null;
  /** The spinner: the first load and reloads we start (retry), never in-page navigation. */
  const [loading, setLoading] = useState(true);
  const [canBack, setCanBack] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  /* Decided once, when the window first opens: hand over this person's session, or forget the
     last one. Neither is repeated on later loads, so stock's own sign-out keeps working. */
  const [firstLoad, setFirstLoad] = useState<{ hash: string; forget: boolean; needPhone: boolean } | null>(null);
  const firstDone = useRef(false);
  /** The stock page's box the pen tapped, mirrored in the app's own writing strip (build 101). */
  /** `pen`: the box was tapped with the S Pen, so the strip takes the cursor at once (build 102). */
  /** The writing strip is wanted on this tablet (Settings -> This device; off from build 105). */
  const stripOn = useRef(false);
  useEffect(() => {
    void readPenStrip().then((on) => { stripOn.current = on; });
    return onPenStripChange((on) => { stripOn.current = on; if (!on) setPenField(null); });
  }, []);
  const [penField, setPenField] = useState<{ id: string; value: string; label: string; numeric: boolean; multiline: boolean; pen: boolean } | null>(null);
  const penFocused = useRef(false);
  const penLeft = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Bumped when Android kills the page to save memory: a fresh one opens in its place (build 97). */
  const [page, setPage] = useState(0);
  // The pen switch in Settings (build 100) takes effect on a fresh page.
  useEffect(() => onWebPenChange(() => setPage((n) => n + 1)), []);
  /** The session the window itself reported, so adopting it does not reload the window. */
  const fromWindow = useRef<string | null>(null);
  const activeRef = useRef(active);
  activeRef.current = active;

  /* One step before the window can start loading: the saved address and whether the last
     person's stock session is to be forgotten, read together. */
  useEffect(() => {
    let alive = true;
    const token = shop.stockToken;
    void Promise.all([
      savedStockUrl().catch(() => null),
      stockSignOutPending(),
    ]).then(([saved, pending]) => {
      if (!alive) return;
      setUrl(saved || shippedStockUrl());
      setFirstLoad(stockFirstLoad(token, pending, Date.now()));
      if (pending) void markStockSignOut(false);
    });
    return () => { alive = false; };
    // Once per mount: App remounts this window when the person changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* Shop PIN: a stock session that arrives after the window opened (renewed quietly on start)
     opens Stock signed in, and the "sign in with your phone" note goes. */
  useEffect(() => {
    const tok = shop.stockToken;
    if (!firstLoad || !firstLoad.needPhone || shop.person || !tok || tok === fromWindow.current) return;
    const next = stockFirstLoad(tok, false, Date.now());
    if (next.hash) setFirstLoad({ hash: next.hash, forget: false, needPhone: false });
  }, [shop.stockToken, shop.person, firstLoad]);

  /** The last stock page the window was on, so a reconnect returns there, not to home. */
  const lastUrl = useRef<string | null>(null);
  const urlRef = useRef(url);
  urlRef.current = url;

  /** The one way the window tries again: clears any pending retry, reloads the last stock page. */
  const retryNow = useCallback(() => {
    if (retryTimer.current) clearTimeout(retryTimer.current);
    retryTimer.current = null;
    setLoading(true);
    const w = web.current;
    if (!w) return;
    // After a failed load the window sits on the failed address, which is the last stock page
    // (tracked in onNavigationStateChange), so reload() returns there -- never home. Otherwise
    // the page is asked to go to the last stock page itself.
    const target = reloadTarget(lastUrl.current, urlRef.current ?? '');
    if (failingRef.current || !target) w.reload();
    else w.injectJavaScript(`try { location.replace(${JSON.stringify(target)}); } catch (e) { location.reload(); } true;`);
  }, []);

  /** A load failed: note when the failing began, and try again after the next wait. */
  const onFail = useCallback(() => {
    failedThisLoad.current = true;
    const now = Date.now();
    setFailingSince((since) => {
      const began = since ?? now;
      if (now - began >= GIVE_UP_AFTER_MS) setGaveUp(true);
      return began;
    });
    if (retryTimer.current) clearTimeout(retryTimer.current);
    const wait = reconnectDelayMs(attempts.current);
    attempts.current += 1;
    retryTimer.current = setTimeout(retryNow, wait);
  }, [retryNow]);

  useEffect(() => () => { if (retryTimer.current) clearTimeout(retryTimer.current); }, []);

  /* While failing, ask stock's /api/health every 3 s (3 s timeout). The moment it answers, reload
     now -- through retryNow, which cancels the scheduled retry, so it never retries twice. */
  const failing = failingSince !== null;
  useEffect(() => {
    if (!failing || !url) return undefined;
    let alive = true;
    let busy = false;
    const probe = async () => {
      if (busy) return;
      busy = true;
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), HEALTH_PROBE_TIMEOUT_MS);
      try {
        const res = await fetch(healthUrl(url), { method: 'GET', signal: ctl.signal, cache: 'no-store' });
        if (alive && res.ok && failingRef.current) retryNow();
      } catch { /* still down */ } finally {
        clearTimeout(timer);
        busy = false;
      }
    };
    const every = setInterval(() => { void probe(); }, HEALTH_PROBE_EVERY_MS);
    return () => { alive = false; clearInterval(every); };
  }, [failing, url, retryNow]);

  // A spinner never outlives 10 seconds, whatever the WebView reports or fails to.
  useEffect(() => {
    if (!loading) return undefined;
    const timer = setTimeout(() => setLoading(false), SPINNER_MAX_MS);
    return () => clearTimeout(timer);
  }, [loading]);

  // Opening the Stock tab, or coming back to the app, tries again at once instead of waiting.
  useEffect(() => {
    if (active && failingRef.current) retryNow();
  }, [active, retryNow]);
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active' && failingRef.current) retryNow();
    });
    return () => sub.remove();
  }, [retryNow]);

  // Build 79: on screen again (tab or app resume) -- focus, handwriting on, last box refocused.
  const wake = useCallback(() => {
    const w = web.current;
    if (!w) return;
    try { (w as unknown as { requestFocus?: () => void }).requestFocus?.(); } catch { /* older webview */ }
    refreshHandwriting();
    w.injectJavaScript(REFOCUS);
  }, []);
  useEffect(() => {
    if (active) wake();
  }, [active, wake]);
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active' && activeRef.current) wake();
    });
    return () => sub.remove();
  }, [wake]);

  // Android's back button walks back through stock's own pages before it leaves the app.
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!active || !canBack) return false;
      web.current?.goBack();
      return true;
    });
    return () => sub.remove();
  }, [active, canBack]);

  const onMessage = useCallback(async (e: WebViewMessageEvent) => {
    let msg: { type?: string; name?: string; mime?: string; data?: string; token?: string; labels?: unknown[]; copies?: number; id?: unknown; value?: unknown; label?: unknown; numeric?: unknown; multiline?: unknown; pen?: unknown };
    try { msg = JSON.parse(e.nativeEvent.data); } catch { return; }
    // Only the stock site may speak to the app (see originOf).
    const stockOrigin = originOf(urlRef.current ?? '');
    if (!stockOrigin || originOf(e.nativeEvent.url ?? '') !== stockOrigin) return;
    // The pen tapped a box in the page: the writing strip follows it (build 101).
    if (msg.type === 'pen-field' && typeof msg.id === 'string') {
      // Off (the usual from build 105): the page's own box is used, kept above the keyboard.
      if (!stripOn.current) return;
      if (penLeft.current) clearTimeout(penLeft.current);
      const m = msg as { id: string; value?: string; label?: string; numeric?: boolean; multiline?: boolean; pen?: boolean };
      // A box in the page has the cursor: the strip shows, and takes the cursor itself when the S Pen
      // tapped the box -- as the page said, or as the tablet itself saw it (build 102).
      const ms = m.pen === true ? 0 : await msSinceStylus();
      setPenField({
        id: m.id, value: String(m.value ?? ''), label: String(m.label ?? ''), numeric: m.numeric === true,
        multiline: m.multiline === true, pen: ms != null && ms < 3000,
      });
      return;
    }
    if (msg.type === 'pen-field-value' && typeof msg.id === 'string') {
      const m = msg as { id: string; value?: string };
      // Typed in the page itself: shown in the strip, unless the strip is being written in.
      if (!penFocused.current) setPenField((f) => (f && f.id === m.id ? { ...f, value: String(m.value ?? '') } : f));
      return;
    }
    if (msg.type === 'pen-field-out') {
      if (penLeft.current) clearTimeout(penLeft.current);
      // Leaving the page's box for the strip is not leaving it: the strip goes only when neither has it.
      penLeft.current = setTimeout(() => { if (!penFocused.current) setPenField(null); }, 400);
      return;
    }
    if (msg.type === 'session') {
      // The window's session is always one the app gave it (it has no sign-in of its own inside
      // the app), or the same person's again after a PIN change: kept, so the next start has it.
      if (typeof msg.token === 'string') fromWindow.current = msg.token.trim();
      shop.keepStockToken(msg.token);
      return;
    }
    if (msg.type === 'need-session') {
      const got = await shop.renewStockToken();
      if (got) {
        fromWindow.current = got;
        web.current?.injectJavaScript(giveSession(got, stockOrigin));
      }
      // Nothing now: the page asks again in a few seconds, and says what to do if it never comes.
      return;
    }
    if (msg.type === 'sign-out') {
      // Sign out in either half signs out of both.
      shop.signOut();
      return;
    }
    if (msg.type === 'open-settings') {
      onOpenSettings?.();
      return;
    }
    if (msg.type === 'print-labels') {
      // Barcode labels from the item page, on the shop's receipt printer. The page waits for the
      // answer; an app without this never answers, and the page says to update it.
      const labels = (Array.isArray(msg.labels) ? msg.labels : []).slice(0, 20).map(checkLabel).filter((l): l is BarcodeLabel => l != null);
      let answer: { ok: boolean; error?: string };
      if (!labels.length) answer = { ok: false, error: 'Nothing to print' };
      else {
        try {
          // The roll comes with the request: the sticker's height (build 107), the gap to the next and
          // the space at its top (build 121). What is absent is the usual figure.
          await printer.printLabels(labels, Number(msg.copies) || 1, readLabelRoll(msg as { heightMm?: unknown; gapMm?: unknown; topMm?: unknown }));
          answer = { ok: true };
        } catch (err) {
          answer = { ok: false, error: err instanceof Error ? err.message : String(err) };
        }
      }
      web.current?.injectJavaScript(
        `window.dispatchEvent(new CustomEvent('labels-printed',{detail:${JSON.stringify(answer)}}));true;`,
      );
      return;
    }
    if (msg.type === 'need-location') {
      // The stock site asks before "Start delivery". Android's location permission is asked
      // here once; the WebView then answers navigator.geolocation (geolocationEnabled below).
      // Works while the app is open on screen; no background tracking in this version.
      let granted = true;
      if (Platform.OS === 'android') {
        const res = await PermissionsAndroid.requestMultiple([
          PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION,
          PermissionsAndroid.PERMISSIONS.ACCESS_COARSE_LOCATION,
        ]);
        granted = Object.values(res).some((v) => v === PermissionsAndroid.RESULTS.GRANTED);
      }
      web.current?.injectJavaScript(
        `window.dispatchEvent(new CustomEvent('location-permission',{detail:{granted:${granted}}}));true;`,
      );
      return;
    }
    if (msg.type !== 'download' || !msg.name || !msg.data) return;
    const safe = msg.name.replace(/[^\w.\-]+/g, '_');
    const file = FileSystem.cacheDirectory + safe;
    await FileSystem.writeAsStringAsync(file, msg.data, { encoding: FileSystem.EncodingType.Base64 });
    if (await Sharing.isAvailableAsync()) {
      await Sharing.shareAsync(file, { mimeType: msg.mime, dialogTitle: safe });
    }
  }, [shop.keepStockToken, shop.renewStockToken, shop.signOut, onOpenSettings, printer]);

  /** The writing strip's Done: the page's box is left as if by hand, and the strip goes. */
  const penDone = () => {
    const f = penField;
    penFocused.current = false;
    setPenField(null);
    if (f) web.current?.injectJavaScript('try{window.__appDoneField(' + JSON.stringify(f.id) + ')}catch(e){};true;');
  };
  // Off screen, or a fresh page: no strip.
  useEffect(() => { if (!active) setPenField(null); }, [active]);
  useEffect(() => { setPenField(null); }, [page]);

  /* Settings asks for a stock page (places, people, ...): go there once the window has loaded. */
  const loadedOnce = useRef(false);
  useEffect(() => onOpenStock((path) => {
    if (!loadedOnce.current) return; // taken on the first load below
    takePendingStockPath();
    web.current?.injectJavaScript(goTo(stockPagePath(urlRef.current ?? '', path)));
  }), []);

  const saveAddress = async () => {
    const next = draft.trim().replace(/\/+$/, '');
    if (!/^https?:\/\//.test(next)) return;
    await AsyncStorage.setItem(STOCK_KEY, next);
    setEditing(false);
    setFailingSince(null);
    setGaveUp(false);
    attempts.current = 0;
    setUrl(next);
  };

  if (url === null || firstLoad === null) {
    return <View style={styles.center}><ActivityIndicator color={C.accent} /></View>;
  }

  if (!url || editing) {
    return (
      <View style={styles.center}>
        <Text style={styles.title}>{t('stock.title')}</Text>
        <Text style={styles.note}>{t('stock.address')}</Text>
            <TextInput
              style={styles.input}
              value={draft}
              onChangeText={setDraft}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              placeholder="https://"
              placeholderTextColor={C.faint}
            />
            <Pressable style={styles.btn} onPress={saveAddress}>
              <Text style={styles.btnText}>{t('common.save')}</Text>
            </Pressable>
      </View>
    );
  }

  return (
    <View style={styles.fill}>
      <WebView
        key={page}
        ref={web}
        // Killed by Android (memory) or crashed, the window stays blank or frozen for good: open
        // it again, on the stock page it was on.
        onRenderProcessGone={() => { setLoading(true); setPage((n) => n + 1); }}
        source={{ uri: page > 0 ? reloadTarget(lastUrl.current, url) || url : firstLoad.hash ? url + '/' + firstLoad.hash : url }}
        style={styles.fill}
        domStorageEnabled
        javaScriptEnabled
        geolocationEnabled
        pullToRefreshEnabled
        allowFileAccess
        setSupportMultipleWindows={false}
        cacheEnabled
        cacheMode="LOAD_DEFAULT"
        injectedJavaScriptBeforeContentLoaded={
          (firstLoad.forget && !firstDone.current ? FORGET_STOCK_SESSION : '') + CATCH_DOWNLOADS
        }
        onMessage={onMessage}
        // Call, Open in Maps and WhatsApp links leave the window for the phone's own apps. Left
        // to the WebView they fail to load, and a failed load reads as "stock unreachable".
        onShouldStartLoadWithRequest={(req) => {
          if (/^(https?|about|blob|data):/i.test(req.url)) return true;
          Linking.openURL(req.url).catch(() => undefined);
          return false;
        }}
        // No spinner here (build 64). Android fires onLoadStart for stock's in-page navigation
        // and for links handed to Linking above, with no onLoadEnd to follow, so a spinner set
        // here never went away. It shows only for the first load and the reloads we start.
        onLoadStart={() => { failedThisLoad.current = false; }}
        onLoadProgress={(e) => { if (e.nativeEvent.progress >= 1) setLoading(false); }}
        onLoadEnd={() => {
          firstDone.current = true;
          if (!failedThisLoad.current) {
            loadedOnce.current = true;
            const pending = takePendingStockPath();
            if (pending) web.current?.injectJavaScript(goTo(stockPagePath(urlRef.current ?? '', pending)));
          }
          setLoading(false);
          if (!failedThisLoad.current) {
            // Loaded: whatever was failing is over.
            attempts.current = 0;
            setFailingSince(null);
            setGaveUp(false);
          }
          if (!activeRef.current) { web.current?.injectJavaScript(DROP_FOCUS); }
        }}
        injectedJavaScript={REPORT_SESSION + TRACK_FOCUS + ONLINE_REFRESH + KEEP_IN_VIEW + PEN_FIELDS}
        // Never Android's own "Error loading page / ERR_CONNECTION_RESET": a blank view, with our
        // overlay over it.
        renderError={() => <View style={styles.fill} />}
        onError={onFail}
        onHttpError={(e) => { if (e.nativeEvent.statusCode >= 500) onFail(); }}
        onNavigationStateChange={(s) => {
          setCanBack(s.canGoBack);
          if (s.url && /^https?:/i.test(s.url) && !/^data:|chrome-error:/i.test(s.url)) lastUrl.current = s.url;
        }}
      />
      {penField && active ? (
        <View style={styles.penBar}>
          <Text style={styles.penLabel} numberOfLines={1}>{'✍ ' + (penField.label || t('stock.penWrite'))}</Text>
          <View style={styles.penRow}>
            <TextInput
              // A new box is a new strip: the cursor goes into it only when the pen tapped the box.
              key={penField.id}
              style={styles.penInput}
              value={penField.value}
              autoFocus={penField.pen}
              multiline={penField.multiline}
              keyboardType={penField.numeric ? 'decimal-pad' : 'default'}
              placeholder={t('stock.penWrite')}
              placeholderTextColor={C.faint}
              onFocus={() => { penFocused.current = true; }}
              onBlur={() => { penFocused.current = false; }}
              onChangeText={(v) => {
                setPenField((f) => (f ? { ...f, value: v } : f));
                web.current?.injectJavaScript('try{window.__appSetField(' + JSON.stringify(penField.id) + ',' + JSON.stringify(v) + ')}catch(e){};true;');
              }}
              onSubmitEditing={() => penDone()}
              returnKeyType="done"
            />
            <Pressable style={styles.penDone} onPress={() => penDone()} accessibilityRole="button">
              <Text style={styles.btnText}>{t('stock.penDone')}</Text>
            </Pressable>
          </View>
        </View>
      ) : null}
      {loading && failingSince === null ? (
        <View style={styles.loadingBar} pointerEvents="none">
          <ActivityIndicator color={C.accent} />
        </View>
      ) : null}
      {/* Failing, but not for long: our own "Connection lost" cover (never Android's error page)
          while it keeps trying. Hidden behind billing, only the small strip. */}
      {failingSince !== null && !(gaveUp && active) ? (
        active ? (
          <View style={[styles.center, styles.cover]} pointerEvents="none">
            <ActivityIndicator color={C.accent} />
            <Text style={styles.note}>{t('stock.connectionLost')}</Text>
          </View>
        ) : (
          <View style={styles.strip} pointerEvents="none">
            <Text style={styles.stripText}>{t('stock.reconnecting')}</Text>
          </View>
        )
      ) : null}
      {/* A minute of failures, on screen: the full panel. It keeps trying underneath. */}
      {gaveUp && active ? (
        <View style={[styles.center, styles.cover]}>
          <Text style={styles.title}>{t('stock.title')}</Text>
          <Text style={styles.note}>{t('stock.offline')}</Text>
          <Pressable
            style={styles.btn}
            onPress={() => { attempts.current = 0; setFailingSince(Date.now()); setGaveUp(false); retryNow(); }}
          >
            <Text style={styles.btnText}>{t('stock.retry')}</Text>
          </Pressable>
          <Pressable onPress={() => { setDraft(url); setEditing(true); }} hitSlop={8}>
            <Text style={styles.link}>{t('stock.change')}</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, minHeight: 0, backgroundColor: C.bg },
  center: {
    flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 12,
    backgroundColor: C.bg,
  },
  title: { ...TYPE.title },
  note: { color: C.soft, textAlign: 'center', maxWidth: 360 },
  input: {
    alignSelf: 'stretch', maxWidth: 420, width: '100%', borderWidth: 1, borderColor: C.lineStrong,
    borderRadius: R.sm, paddingHorizontal: 12, paddingVertical: 10, color: C.ink,
    backgroundColor: C.card,
  },
  btn: {
    backgroundColor: C.accent, borderRadius: R.pill, paddingHorizontal: 22, paddingVertical: 10,
  },
  btnText: { color: C.accentInk, fontWeight: '700' },
  link: { color: C.accentDeep, fontWeight: '600' },
  loadingBar: { position: 'absolute', top: 10, alignSelf: 'center' },
  cover: { ...StyleSheet.absoluteFillObject },
  strip: {
    position: 'absolute', top: 8, alignSelf: 'center', backgroundColor: C.card, borderRadius: R.pill,
    borderWidth: 1, borderColor: C.lineStrong, paddingHorizontal: 14, paddingVertical: 6,
  },
  stripText: { color: C.soft, fontWeight: '600' },
  penBar: { backgroundColor: C.card, borderTopWidth: 1, borderColor: C.lineStrong, paddingHorizontal: 10, paddingVertical: 8, gap: 6 },
  penLabel: { color: C.soft, fontWeight: '700' },
  penRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  penInput: {
    flex: 1, minHeight: 52, fontSize: 20, color: C.ink, backgroundColor: C.bg, borderWidth: 1, borderColor: C.accent,
    borderRadius: R.sm, paddingHorizontal: 12, paddingVertical: 8,
  },
  penDone: { backgroundColor: C.accent, borderRadius: R.pill, paddingHorizontal: 20, paddingVertical: 12 },
});
