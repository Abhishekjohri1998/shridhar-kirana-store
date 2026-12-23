import { useEffect, useRef, useState } from 'react';
import { ROWS_STEP } from '@shridhar/shared';
import { useShop } from '../lib/useShop';

/**
 * A long list drawn a few rows at a time (build 118): more as it is scrolled to its end, or by the
 * button. `pages` reads older rows from the server once those here are nearly used up. The list
 * starts from its top again when `key` changes (another filter, another search).
 */
export function useRows<T>(rows: readonly T[], key: string, pages?: { more: boolean; busy: boolean; loadMore: () => void }) {
  const [shown, setShown] = useState(ROWS_STEP);
  useEffect(() => setShown(ROWS_STEP), [key]);
  const next = () => {
    setShown((n) => Math.min(n, rows.length) + ROWS_STEP);
    if (pages?.more && shown + ROWS_STEP >= rows.length) pages.loadMore();
  };
  return {
    rows: rows.slice(0, shown),
    foot: <MoreRow left={shown < rows.length || pages?.more === true} busy={pages?.busy === true && shown >= rows.length} onMore={next} at={shown + '/' + rows.length} />,
  };
}

/** The foot of a long list: scrolled into view it asks for more by itself; the button does too. */
export function MoreRow({ left, busy, onMore, at }: { left: boolean; busy: boolean; onMore: () => void; at: string }) {
  const { t } = useShop();
  const foot = useRef<HTMLDivElement>(null);
  const go = useRef(onMore);
  go.current = onMore;
  // Watched afresh after each step (`at`), so a tall screen goes on filling until it is full.
  useEffect(() => {
    const el = foot.current;
    if (!left || !el || typeof IntersectionObserver === 'undefined') return undefined;
    const seen = new IntersectionObserver((hits) => { if (hits.some((h) => h.isIntersecting)) go.current(); }, { rootMargin: '400px' });
    seen.observe(el);
    return () => seen.disconnect();
  }, [left, at]);
  if (!left) return null;
  return (
    <div ref={foot} className="more-row">
      <button type="button" className="btn plain" disabled={busy} onClick={onMore}>
        {busy ? t('common.loadingMore') : t('common.showMore')}
      </button>
    </div>
  );
}
