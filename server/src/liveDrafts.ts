/*
 * The bills being written on the shop's devices right now (build 111), so every device can see
 * the others' and take one over. Kept in memory only: an open bill is not part of the book, and a
 * restart loses nothing that matters -- each device sends its own again within seconds.
 */
import type { LiveDraft, LiveDraftEntry } from '@shridhar/shared';

type Entry = LiveDraftEntry & { device: string; takenBy?: string };

/** An open bill not heard of for this long is gone: its device went away. */
export const LIVE_DRAFT_TTL_MS = 10 * 60_000;
/** Most open bills held at once, over every device. */
const MAX_DRAFTS = 200;

const drafts = new Map<string, Entry>();

function prune(now: number): void {
  for (const [id, e] of drafts) if (now - e.at > LIVE_DRAFT_TTL_MS) drafts.delete(id);
}

/** A device's open bill, new or changed. Taken over elsewhere: said so, and left as it was. */
export function putLiveDraft(device: string, deviceName: string, total: number, draft: LiveDraft, now = Date.now()): { taken: string | null } {
  prune(now);
  const was = drafts.get(draft.draftId);
  if (was?.takenBy) return { taken: was.takenBy };
  if (!was && drafts.size >= MAX_DRAFTS) return { taken: null };
  drafts.set(draft.draftId, { draftId: draft.draftId, device, deviceName, at: now, total, draft });
  return { taken: null };
}

/** Saved, cleared or closed on its device. Only that device takes its own bill down. */
export function dropLiveDraft(draftId: string, device: string): void {
  const e = drafts.get(draftId);
  if (e && e.device === device && !e.takenBy) drafts.delete(draftId);
}

/** The other devices' open bills, newest first; and this device's ones taken over elsewhere. */
export function listLiveDrafts(device: string, now = Date.now()): { drafts: LiveDraftEntry[]; taken: { draftId: string; by: string }[] } {
  prune(now);
  const others: LiveDraftEntry[] = [];
  const taken: { draftId: string; by: string }[] = [];
  for (const e of drafts.values()) {
    if (e.device === device) {
      if (e.takenBy) taken.push({ draftId: e.draftId, by: e.takenBy });
      continue;
    }
    if (e.takenBy) continue;
    others.push({ draftId: e.draftId, deviceName: e.deviceName, at: e.at, total: e.total, draft: e.draft });
  }
  others.sort((a, b) => b.at - a.at);
  return { drafts: others, taken };
}

/** Another device takes this bill over: the bill as it was, or null if it is gone or already taken. */
export function takeLiveDraft(draftId: string, device: string, deviceName: string, now = Date.now()): LiveDraft | null {
  prune(now);
  const e = drafts.get(draftId);
  if (!e || e.takenBy || e.device === device) return null;
  e.takenBy = deviceName;
  // Kept a while longer, so its own device learns it went.
  e.at = now;
  return e.draft;
}

/** For the tests: start empty. */
export function clearLiveDrafts(): void {
  drafts.clear();
}
