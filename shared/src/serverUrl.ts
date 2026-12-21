/**
 * Turning what someone typed into an address the phone can actually call.
 *
 * The phone app asks for this once, and people type the shortest thing that identifies the
 * machine: "192.168.1.5:4000" on the shop wifi, or a hostname for a hosted server. Both need a
 * scheme added, but not the same one.
 *
 * Guessing http for everything was wrong in a way that hid itself: Android has blocked cleartext
 * by default since API 28, so a public hostname given without a scheme became an http request
 * the operating system refused, and the app reported it as "check the address and the wifi" --
 * pointing at the network when the fault was the scheme.
 *
 * So: private addresses get http, because nothing on a shop LAN has a certificate. Everything
 * else gets https, because anything reachable from outside the shop had better have one.
 */

/** localhost, loopback, link-local, .local, and the three private IPv4 ranges. */
function isLocalHost(host: string): boolean {
  const bare = host.replace(/:\d+$/, '').toLowerCase();
  if (bare === 'localhost' || bare.endsWith('.local')) return true;
  if (bare === '::1' || bare === '[::1]') return true;

  const parts = bare.split('.');
  if (parts.length !== 4 || !parts.every((p) => /^\d{1,3}$/.test(p))) return false;
  const [a, b] = parts.map(Number) as [number, number, number, number];
  if (a === 127 || a === 10) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 169 && b === 254) return true;
  return false;
}

/**
 * Build 116: a saved address that an earlier build shipped (`retired`, from app.json) becomes the
 * address shipped now; anything else, null. Asked once per device, so one pointed back at an old
 * address afterwards keeps it. Some public wifi cuts any connection naming sslip.io.
 */
export function movedAddress(saved: string | null | undefined, retired: unknown, shipped: string): string | null {
  if (!saved || !shipped || !Array.isArray(retired)) return null;
  const key = (s: string) => s.trim().replace(/\/+$/, '').toLowerCase();
  return retired.some((r) => typeof r === 'string' && key(r) === key(saved)) ? shipped : null;
}

/**
 * A stock page under the stock address's folder: '/admin/places' at https://x/stock is
 * '/stock/admin/places', and stays '/admin/places' at an address with no folder. A pattern, not
 * `new URL()`, which React Native only partly implements.
 */
export function stockPagePath(stockUrl: string, path: string): string {
  const m = /^https?:\/\/[^/?#]+([^?#]*)/i.exec(String(stockUrl ?? '').trim());
  return (m?.[1] ?? '').replace(/\/+$/, '') + path;
}

/** Accepts "192.168.1.5:4000" as readily as a full URL, and drops a trailing slash. */
export function normaliseServerUrl(raw: string): string {
  const typed = String(raw ?? '').trim();
  if (!typed) return '';

  const withScheme = /^https?:\/\//i.test(typed)
    ? typed
    : (isLocalHost(typed.split('/')[0] ?? '') ? 'http://' : 'https://') + typed;

  return withScheme.replace(/\/+$/, '');
}
