import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  LIVE_HEARTBEAT_MS, LIVE_POLL_MS, draftForDevices, draftTotal, lineHasSomething, type Draft, type LiveDraft, type LiveDraftEntry,
} from '@shridhar/shared';
import { api } from './api';
import { useShop } from './useShop';

/*
 * Bills being written on the shop's other devices (build 111). Every few seconds this device sends
 * its own open bills (only when changed, or every LIVE_HEARTBEAT_MS so they stay listed), takes
 * down the ones saved, cleared or closed, and reads the others'. A bill another device took over
 * is closed here, and `moved` says where it went. Saved bills need none of this: the book stamp
 * already brings them to every device within seconds.
 */
export function useLiveDrafts() {
  const shop = useShop();
  const [others, setOthers] = useState<LiveDraftEntry[]>([]);
  const [moved, setMoved] = useState<string | null>(null);
  const device = useRef<string | null>(null);
  const sent = useRef(new Map<string, { json: string; at: number }>());
  const packed = useRef(new WeakMap<Draft, { body: LiveDraft; json: string }>());
  const othersSig = useRef('');
  const shopRef = useRef(shop);
  shopRef.current = shop;
  const deviceName = shop.person?.name?.trim() || shop.t('live.tablet');
  const nameRef = useRef(deviceName);
  nameRef.current = deviceName;

  useEffect(() => {
    let alive = true;
    void tabletDeviceId().then((id) => { if (alive) device.current = id; });
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (!shop.signedIn) { setOthers([]); return undefined; }
    let alive = true;
    let busy = false;
    const tick = async () => {
      const me = device.current;
      if (busy || !me || AppState.currentState !== 'active') return;
      busy = true;
      try {
        const s = shopRef.current;
        const step = s.settings.roundTo ?? 0;
        // Ours: every open bill with something on it, but not a saved bill being edited.
        const mine = s.drafts.filter((d) => !d.editsBill && d.lines.some(lineHasSomething));
        const now = Date.now();
        for (const d of mine) {
          // Packed once per version of the bill (build 115): a bill changes by being replaced, so an
          // unchanged one is not thinned and encoded again every few seconds.
          let p = packed.current.get(d);
          if (!p) {
            const body = draftForDevices(d);
            p = { body, json: JSON.stringify(body) };
            packed.current.set(d, p);
          }
          const { body, json } = p;
          const was = sent.current.get(d.draftId);
          if (was && was.json === json && now - was.at < LIVE_HEARTBEAT_MS) continue;
          const r = await api.putLiveDraft({ device: me, deviceName: nameRef.current, total: draftTotal(d, step), draft: body });
          sent.current.set(d.draftId, { json, at: now });
          if (r.taken) takenAway(d.draftId, r.taken);
        }
        for (const id of [...sent.current.keys()]) {
          if (mine.some((d) => d.draftId === id)) continue;
          sent.current.delete(id);
          void api.dropLiveDraft(id, me).catch(() => undefined);
        }
        const got = await api.liveDrafts(me);
        if (!alive) return;
        // Only when something changed (build 115): a new list every few seconds redrew the whole
        // Bill screen, under the pen, for nothing.
        const sig = got.drafts.map((x) => x.draftId + ':' + x.at + ':' + x.total).join('|');
        if (sig !== othersSig.current) {
          othersSig.current = sig;
          setOthers(got.drafts);
        }
        for (const t of got.taken) takenAway(t.draftId, t.by);
      } catch {
        // Offline, or an older server without /live: billing carries on as before.
      } finally {
        busy = false;
      }
    };
    // Taken over on another device: the tab here closes, and the screen says where it went.
    const takenAway = (draftId: string, by: string) => {
      sent.current.delete(draftId);
      const d = shopRef.current.drafts.find((x) => x.draftId === draftId);
      if (!d) return;
      shopRef.current.closeBill(d.id);
      setMoved(by);
    };
    void tick();
    const timer = setInterval(() => void tick(), LIVE_POLL_MS);
    return () => { alive = false; clearInterval(timer); };
  }, [shop.signedIn]);

  /** Carry another device's bill on here; it closes there. False if it went meanwhile, or no tab is free. */
  const take = useCallback(async (entry: LiveDraftEntry): Promise<boolean> => {
    const me = device.current;
    if (!me) return false;
    try {
      const { draft } = await api.takeLiveDraft(entry.draftId, me, nameRef.current);
      setOthers((list) => list.filter((x) => x.draftId !== entry.draftId));
      return await shopRef.current.openLiveDraft(draft);
    } catch {
      return false;
    }
  }, []);

  return { others, take, moved, clearMoved: () => setMoved(null) };
}

/** This tablet's own id, made once and kept: which open bills are its own. */
async function tabletDeviceId(): Promise<string> {
  const KEY = 'shridhar.deviceId';
  try {
    const had = await AsyncStorage.getItem(KEY);
    if (had) return had;
    const made = 'tab-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
    await AsyncStorage.setItem(KEY, made);
    return made;
  } catch {
    return 'tab-' + Math.random().toString(36).slice(2, 12);
  }
}
