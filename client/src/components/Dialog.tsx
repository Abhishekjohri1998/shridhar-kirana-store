import { useEffect, useRef, type ReactNode } from 'react';

/**
 * Modal built on a plain div rather than <dialog>, because the receipt preview needs to scroll
 * inside it on a phone and Safari's dialog sizing fights that.
 */
export function Dialog({
  title,
  onClose,
  children,
  footer,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;

  /*
   * Once, as it opens (build 121). This used to run again whenever `onClose` was a new function, which
   * is every time the page redraws -- so after each key typed in a dialog the cursor was taken out of
   * the box, and an amount or a name could only be typed one key at a time.
   */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close.current();
    };
    document.addEventListener('keydown', onKey);
    // Move focus in, so a keyboard or screen-reader user is not left behind on the page below. A box
    // that asked for the cursor itself (autoFocus) keeps it.
    if (!panel.current?.contains(document.activeElement)) panel.current?.focus();
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className="backdrop" onMouseDown={onClose}>
      <div
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        ref={panel}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <h2>{title}</h2>
        {/* The body scrolls, the heading and the buttons do not: a long receipt used to push the
            way out of the dialog below the bottom of the screen. */}
        <div className="dialog-body">{children}</div>
        {footer ? <div className="dialog-actions">{footer}</div> : null}
      </div>
    </div>
  );
}
