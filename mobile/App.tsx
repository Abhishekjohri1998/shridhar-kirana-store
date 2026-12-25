import { memo, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ActivityIndicator, Alert, Animated, Easing, Pressable, StatusBar, StyleSheet, Text, View,
} from 'react-native';
// Imported by weight, not from the package root: the root re-exports all four faces and metro
// then bundles every one of them, which is three quarters of a megabyte of fonts the app never
// draws with -- paid for on every over-the-air update, on a shop's mobile data.
import { Caveat_700Bold } from '@expo-google-fonts/caveat/700Bold';
import { useFonts } from 'expo-font';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { money, pickLang, shortcutFor, type MsgKey } from '@shridhar/shared';
import { Mark, SECTION_ICONS } from './src/components/Icons';
import { onHardwareShortcut, setBillShowing, setScanCatch, setShortcuts } from './src/lib/native';
import { PrintGate, PrintProvider } from './src/lib/usePrint';
import { ScreenShowing } from './src/lib/showing';
import { ShopGate, ShopProvider, useKeepFresh, useShop } from './src/lib/useShop';
import { reportInsets, useHeldInsets } from './src/lib/screenEdges';
import { BillScreen } from './src/screens/BillScreen';
import { Calculator } from './src/components/Calculator';
import { CustomersScreen } from './src/screens/CustomersScreen';
import { HistoryScreen } from './src/screens/HistoryScreen';
import { LoginScreen } from './src/screens/LoginScreen';
import { PersonLoginScreen } from './src/screens/PersonLoginScreen';
import { ServerScreen } from './src/screens/ServerScreen';
import { SettingsScreen } from './src/screens/SettingsScreen';
import { StockScreen } from './src/screens/StockScreen';
import { onOpenStock } from './src/lib/stockNav';
import { applySavedWebPen } from './src/lib/webPen';
import { C, R, T, TYPE, handFont, shadow } from './src/theme';

const TABS = [
  { key: 'bill', label: 'nav.bill' },
  { key: 'customers', label: 'nav.customers' },
  { key: 'history', label: 'nav.history' },
  { key: 'settings', label: 'nav.settings' },
] as const;

type TabKey = (typeof TABS)[number]['key'];

/* Drawn again only when something of theirs changes, never because the shell around them did. */
const CustomersTab = memo(CustomersScreen);
const HistoryTab = memo(HistoryScreen);
const SettingsTab = memo(SettingsScreen);

/** A tab that stays mounted and sits still while it is not showing (see ShopGate). `front`: billing is up, not Stock. */
function StillTab({ active, front, children }: { active: boolean; front: boolean; children: ReactNode }) {
  return (
    <View style={active ? styles.visible : styles.hidden}>
      <ScreenShowing.Provider value={active && front}>
        <ShopGate active={active}>
          <PrintGate active={active}>{children}</PrintGate>
        </ShopGate>
      </ScreenShowing.Provider>
    </View>
  );
}

/**
 * One tab. The icon lifts a hair when its section is the active one -- a pixel of movement, but
 * it is what stops the bar reading as a painted-on strip.
 */
function Tab({
  tab, active, badge, label, onPress,
}: {
  tab: TabKey;
  active: boolean;
  badge: number;
  label: string;
  onPress: () => void;
}) {
  const Icon = SECTION_ICONS[tab];
  const lift = useRef(new Animated.Value(active ? 1 : 0)).current;

  useEffect(() => {
    Animated.timing(lift, {
      toValue: active ? 1 : 0,
      duration: T.base,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start();
  }, [active, lift]);

  return (
    <Pressable style={styles.tab} onPress={onPress}>
      <Animated.View
        style={{
          transform: [
            { translateY: lift.interpolate({ inputRange: [0, 1], outputRange: [0, -1] }) },
            { scale: lift.interpolate({ inputRange: [0, 1], outputRange: [1, 1.07] }) },
          ],
        }}
      >
        <Icon size={22} color={active ? C.accentDeep : C.soft} />
      </Animated.View>

      <Text style={[styles.tabLabel, active && styles.tabLabelActive]} numberOfLines={1}>
        {label}
      </Text>

      {badge > 0 ? <Text style={styles.tabBadge}>{badge}</Text> : null}
    </Pressable>
  );
}

/**
 * How tall the safe area actually measured, handed down to the shell as a floor.
 *
 * The shell is told to fill its parent, and on one tablet it did not -- the totals and the tab
 * bar ended up stranded mid-screen. Three fixes assumed a height and all three missed; this one
 * measures. A parent cannot disagree with itself, so unlike an explicit window height it can
 * never overflow.
 *
 * Kept now that the fault is settled: the device that showed it reports shell and safe area at
 * the same height, which is this doing its job.
 */
const safeFrame = { height: 0, subscribers: new Set<(h: number) => void>() };

function useSafeFrame(): number {
  const [height, setHeight] = useState(safeFrame.height);
  useEffect(() => {
    safeFrame.subscribers.add(setHeight);
    return () => { safeFrame.subscribers.delete(setHeight); };
  }, []);
  return height;
}

function reportSafeFrame(height: number): void {
  const next = Math.round(height);
  if (next === safeFrame.height) return;
  safeFrame.height = next;
  safeFrame.subscribers.forEach((fn) => fn(next));
}

function Shell() {
  const shop = useShop();
  const [tab, setTab] = useState<TabKey>('bill');
  /* Which program is on screen. Stock is the stock website in a window (see StockScreen): opened
     hidden ahead of time for whoever will use it (see stockMounted), then kept, and billing stays mounted underneath it so a bill
     half written is still there on the way back. */
  const [app, setApp] = useState<'billing' | 'stock'>('billing');
  const [stockOpened, setStockOpened] = useState(false);
  // Held until the face is ready, so no heading is drawn once in the wrong font and again in
  // the right one.
  const [fontsReady] = useFonts({ Caveat_700Bold });
  /*
   * The bar's width as state, not a ref: the marker's travel is read from it while rendering,
   * and a ref filled in by onLayout never caused that render -- so the marker's travel stayed
   * 0 and the green bar sat over Bill whichever tab was showing.
   */
  const [barWidth, setBarWidth] = useState(0);
  const slide = useRef(new Animated.Value(0)).current;
  /*
   * The marker follows the active tab itself, not whatever pressed it: a tap, Alt+B/C/H/S, F9,
   * F1 back from Stock and any other setTab all move it the same way. The indicator slides
   * between tabs rather than jumping, which is the cheapest way to say "you are still in the
   * same app, one section over".
   */
  useEffect(() => {
    Animated.spring(slide, {
      toValue: Math.max(0, TABS.findIndex((t) => t.key === tab)),
      damping: 18,
      stiffness: 220,
      mass: 0.7,
      useNativeDriver: true,
    }).start();
  }, [tab, slide]);
  const frame = useSafeFrame();
  const insets = useHeldInsets();

  /*
   * A hardware keyboard's shortcuts (build 63). F1 swaps Billing and Stock from anywhere in the
   * app once someone is in; the rest are the bill screen's and only live while it is showing,
   * so no other screen loses a key. Alt+B, Alt+S (F9 too) and Alt+C (Customers) work
   * from every screen. Alt+H, Alt+B, Alt+S, F9 and Alt+C are handled here, where the tabs are; the bill screen
   * handles everything else.
   */
  // The pen in the Stock tab: this device's choice, before the stock page is laid out (build 100).
  useEffect(() => { void applySavedWebPen(); }, []);
  const goRef = useRef<(next: TabKey) => void>(() => undefined);
  const openBill = useCallback(() => goRef.current('bill'), []);
  const working = shop.ready && !!shop.serverUrl && shop.signedIn && !shop.locked && !shop.stockOnly;
  useEffect(() => {
    setShortcuts(!working ? 0 : app === 'billing' && tab === 'bill' ? 2 : 1);
  }, [working, app, tab]);
  useEffect(() => () => setShortcuts(0), []);
  // The barcode scanner (build 87): read as a scan only while the bill screen shows.
  useEffect(() => {
    setScanCatch(working && app === 'billing' && tab === 'bill');
  }, [working, app, tab]);
  useEffect(() => () => setScanCatch(false), []);
  // The pen in text boxes (build 117): the Bill screen in Write mode keeps it out of them.
  useEffect(() => {
    setBillShowing(working && app === 'billing' && tab === 'bill');
  }, [working, app, tab]);
  useEffect(() => () => setBillShowing(false), []);
  // History and the Bill screen reload every 60 s while they show (the tabs stay mounted).
  useKeepFresh(working && app === 'billing' && (tab === 'bill' || tab === 'history'));
  useEffect(() => onHardwareShortcut((e) => {
    const global = shortcutFor(e, false);
    if (global === 'toggleApp') {
      setApp((a) => (a === 'billing' ? 'stock' : 'billing'));
      setStockOpened(true);
    } else if (global === 'bill' || global === 'settings' || global === 'customers') {
      // Alt+B, Alt+S / F9 and Alt+C: from anywhere, including Stock.
      setApp('billing');
      goRef.current(global);
    } else if (shortcutFor(e) === 'history') {
      setApp('billing');
      goRef.current('history');
    }
  }), []);

  // Settings opens a stock page (places, people, ...): show the Stock tab; the window goes there.
  useEffect(() => onOpenStock(() => {
    setApp('stock');
    setStockOpened(true);
  }), []);

  if (!shop.ready || !fontsReady) {
    return (
      <View style={styles.loading}>
        <Mark size={44} color={C.accentEdge} />
        <ActivityIndicator color={C.accent} style={{ marginTop: 18 }} />
      </View>
    );
  }

  // Three gates, in the order a new phone hits them: where is the server, who are you, then work.
  if (!shop.serverUrl) return <ServerScreen />;
  // Phone + PIN first; the shop PIN is the way in when stock cannot be asked.
  if (!shop.signedIn && !shop.stockOnly) return shop.pinMode ? <LoginScreen /> : <PersonLoginScreen />;
  // APK 82: a cold start with a saved session asks for the sign-in again, before anything else
  // (the Stock window is not mounted, nor handed a token, until it passes). A resume never locks.
  if (shop.locked) return <LoginScreen locked />;

  const askSwitchUser = () => {
    Alert.alert(shop.t('login.switchUser'), shop.t('login.switchAsk'), [
      { text: shop.t('common.cancel'), style: 'cancel' },
      { text: shop.t('login.switchUser'), onPress: shop.switchUser },
    ]);
  };

  /* A shop worker or the godown: stock's own screens, already signed in, and nothing else. */
  if (shop.stockOnly) {
    return (
      <View style={[styles.shell, frame > 0 ? { minHeight: frame } : null]}>
        <View style={styles.header}>
          <Mark size={24} color={C.accent} />
          <Text style={[styles.headerText, handFont(shop.person?.name ?? '', 19)]} numberOfLines={1}>
            {shop.person?.name || shop.t('nav.stock')}
          </Text>
          <Pressable style={styles.switchItem} onPress={askSwitchUser} hitSlop={6}>
            <Text style={styles.switchText}>{shop.t('login.switchUser')}</Text>
          </Pressable>
        </View>
        <View style={[styles.visible, { paddingBottom: insets.bottom }]}>
          <StockScreen active />
        </View>
      </View>
    );
  }

  /* Stock is loaded hidden as soon as someone who will use it is in -- an admin, or anyone who
     brought a stock session -- so the first tap on Stock shows it at once instead of a spinner. */
  const stockMounted = stockOpened || shop.person?.role === 'admin' || shop.stockToken != null;

  const index = TABS.findIndex((t) => t.key === tab);
  const shopName = pickLang(shop.settings.shopName, shop.settings.shopNameKn, shop.lang) || shop.t('app.brand');

  const go = (next: TabKey) => {
    // The marker moves on its own when `tab` changes (the effect above).
    setTab(next);
  };
  goRef.current = go;

  return (
    <PrintProvider>
      {/*
        * The floor stays, keyboard or no keyboard.
        *
        * Taking it off while the keyboard was up was tried once and made things worse rather
        * than better: on the shop's tablet the shell stopped filling the window altogether, so
        * the slip lost its rows and a band of dead space opened above the keyboard. Room for
        * the line being written is found by showing less of the bill (see BillScreen), not by
        * arguing with the window.
        */}
      <View
        style={[styles.shell, frame > 0 ? { minHeight: frame } : null]}
      >
        <View style={styles.header}>
          <Mark size={24} color={C.accent} />
          <Text style={[styles.headerText, handFont(shopName, 19)]} numberOfLines={1}>
            {shopName}
          </Text>
          {app === 'billing' ? <Calculator /> : null}
          {app === 'billing' ? (
            <Text style={styles.badge}>{shop.t('app.today', { amount: money(shop.today.total) })}</Text>
          ) : null}
          {shop.person ? (
            <Pressable onPress={askSwitchUser} hitSlop={6} accessibilityLabel={shop.t('login.switchUser')}>
              <Text style={styles.person} numberOfLines={1}>{shop.person.name || shop.t('login.switchUser')}</Text>
            </Pressable>
          ) : null}
          <View style={styles.switch}>
            {(['billing', 'stock'] as const).map((key) => (
              <Pressable
                key={key}
                style={[styles.switchItem, app === key && styles.switchOn]}
                onPress={() => {
                  setApp(key);
                  if (key === 'stock') setStockOpened(true);
                }}
                accessibilityRole="tab"
                accessibilityState={{ selected: app === key }}
              >
                <Text style={[styles.switchText, app === key && styles.switchTextOn]}>
                  {key === 'billing' ? shop.t('nav.billing') : shop.t('nav.stock')}
                </Text>
              </Pressable>
            ))}
          </View>
        </View>

        {stockMounted ? (
          <View
            style={app === 'stock' ? styles.visible : styles.hidden}
            pointerEvents={app === 'stock' ? 'auto' : 'none'}
            importantForAccessibility={app === 'stock' ? 'auto' : 'no-hide-descendants'}
          >
            <StockScreen
              active={app === 'stock'}
              // The stock site's "App settings": the one Settings, billing's tab.
              onOpenSettings={() => { setApp('billing'); goRef.current('settings'); }}
            />
          </View>
        ) : null}


        {/* All five stay mounted. Keeping the cart alive while the shopkeeper checks a rate on
            another tab matters more here than saving a few megabytes. */}
        <View style={[styles.body, app !== 'billing' && styles.hidden]}>
          <View style={tab === 'bill' ? styles.visible : styles.hidden}>
            <ScreenShowing.Provider value={tab === 'bill' && app === 'billing'}>
              <BillScreen />
            </ScreenShowing.Provider>
          </View>
          <StillTab active={tab === 'customers'} front={app === 'billing'}>
            <CustomersTab onOpenBill={openBill} />
          </StillTab>
          <StillTab active={tab === 'history'} front={app === 'billing'}>
            <HistoryTab onOpenBill={openBill} />
          </StillTab>
          <StillTab active={tab === 'settings'} front={app === 'billing'}>
            <SettingsTab />
          </StillTab>
        </View>

        <View
          style={[styles.tabBar, { paddingBottom: insets.bottom }, app !== 'billing' && styles.hidden]}
          onLayout={(e) => {
            setBarWidth(e.nativeEvent.layout.width);
            slide.setValue(index);
          }}
        >
          <Animated.View
            style={[
              styles.indicator,
              {
                width: `${100 / TABS.length}%`,
                transform: [
                  {
                    translateX: slide.interpolate({
                      inputRange: [0, 1],
                      outputRange: [0, barWidth / TABS.length],
                    }),
                  },
                ],
              },
            ]}
          >
            <View style={styles.indicatorInk} />
          </Animated.View>

          {TABS.map((item) => (
            <Tab
              key={item.key}
              tab={item.key}
              active={tab === item.key}
              badge={item.key === 'customers' ? shop.inactive.length : 0}
              label={shop.t(item.label as MsgKey)}
              onPress={() => go(item.key)}
            />
          ))}
        </View>
      </View>
    </PrintProvider>
  );
}

/** Plain padding rather than SafeAreaView, so the child is free to state its own height. */
function SafeArea({ children }: { children: React.ReactNode }) {
  const live = useSafeAreaInsets();
  const measured = useHeldInsets();
  /*
   * Until something has actually been measured, the live figures are the best there is -- going
   * through the effect first would draw the header under the status bar for a frame. After that
   * the held ones win, which is the whole point.
   */
  const insets = measured.top === 0 && measured.bottom === 0 ? live : measured;

  // Ignored while a dialog is up: see `held`.
  useEffect(() => {
    reportInsets(live.top, live.bottom);
  }, [live.top, live.bottom]);

  /*
   * Padded at the top only. The gesture bar's share at the foot is padding *inside* the tab bar
   * instead, so the bar's own surface reaches the bottom edge of the glass and there is no strip
   * of background below it to mistake for the bar having moved.
   */
  return (
    <View
      style={[styles.safe, { paddingTop: insets.top }]}
      onLayout={(e) => reportSafeFrame(e.nativeEvent.layout.height - insets.top)}
    >
      {children}
    </View>
  );
}

export default function App() {
  return (
    // Gesture handler needs a root of its own, and it has to be the outermost view or the
    // writing strip never receives a touch.
    <GestureHandlerRootView style={styles.root}>
      <SafeAreaProvider>
        <StatusBar barStyle="dark-content" backgroundColor={C.card} />
        <ShopProvider>
          <SafeArea>
            <Shell />
          </SafeArea>
        </ShopProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.bg },
  safe: { flex: 1, minHeight: 0, backgroundColor: C.bg },
  /* Fills its parent, with a floor of whatever the parent measured -- see safeFrame. An
     explicit height from useWindowDimensions was tried once and backfired: under the old
     portrait lock the hook reported a height the parent did not have and the shell froze at the
     wrong size. The floor here comes from the parent itself, so the two cannot disagree. */
  shell: { flex: 1, backgroundColor: C.bg },
  loading: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: C.bg },

  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 10,
    backgroundColor: C.card,
    borderBottomWidth: 1,
    borderColor: C.line,
    gap: 10,
  },
  headerText: { ...TYPE.title, flex: 1 },
  badge: {
    fontSize: 12,
    fontWeight: '600',
    color: C.accentDeep,
    backgroundColor: C.accentWash,
    borderWidth: 1,
    borderColor: C.accentEdge,
    borderRadius: R.pill,
    paddingHorizontal: 11,
    paddingVertical: 4,
    overflow: 'hidden',
  },

  // minHeight 0 so a tall child cannot push the row taller than the screen; without it a
  // scroll view inside can refuse to shrink and the whole shell grows past the window.
  body: { flex: 1, minHeight: 0 },
  visible: { flex: 1, minHeight: 0 },
  hidden: { display: 'none' },

  /* Billing | Stock, at the top right: two programs, one app. */
  switch: {
    flexDirection: 'row',
    backgroundColor: C.well,
    borderRadius: R.pill,
    padding: 3,
  },
  switchItem: { paddingHorizontal: 14, paddingVertical: 6, borderRadius: R.pill },
  switchOn: { backgroundColor: C.card, ...shadow(1) },
  switchText: { fontSize: 13, fontWeight: '600', color: C.soft },
  person: { fontSize: 13, fontWeight: '600', color: C.soft, maxWidth: 140, textDecorationLine: 'underline' },
  switchTextOn: { color: C.accentDeep, fontWeight: '800' },

  tabBar: {
    flexDirection: 'row',
    borderTopWidth: 1,
    borderColor: C.line,
    backgroundColor: C.card,
    ...shadow(2),
  },
  indicator: { position: 'absolute', top: 0, left: 0, alignItems: 'center' },
  indicatorInk: { width: 32, height: 3, borderRadius: 3, backgroundColor: C.accentBright },

  tab: { flex: 1, alignItems: 'center', paddingTop: 10, paddingBottom: 8, gap: 3 },
  tabLabel: { fontSize: 11, color: C.soft, fontWeight: '600' },
  tabLabelActive: { color: C.accentDeep, fontWeight: '800' },
  tabBadge: {
    position: 'absolute',
    top: 4,
    right: 14,
    minWidth: 17,
    textAlign: 'center',
    backgroundColor: C.danger,
    color: '#fff',
    fontSize: 10,
    fontWeight: '700',
    lineHeight: 17,
    borderRadius: R.pill,
    paddingHorizontal: 4,
    overflow: 'hidden',
  },
});
