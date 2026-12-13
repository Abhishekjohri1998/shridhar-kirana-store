import { useEffect, useRef, useState, type CSSProperties } from 'react';
import {
  GIVEN_MARK, INK_BLEED, INK_STROKE_DOTS, inkBounds, inkToSvgPath,
  type Ink, type ReceiptDoc,
} from '@shridhar/shared';

/** Sizes are printer dots. `--dot` converts them: screen pixels on screen, millimetres in the
 *  print stylesheet, so the preview and the paper cannot drift apart. */
const dots = (n: number) => 'calc(var(--dot) * ' + n + ')';

function textStyle(size: number, bold?: boolean): CSSProperties {
  return { fontSize: dots(size), lineHeight: 1.5, fontWeight: bold ? 700 : 400 };
}

/**
 * Handwriting as SVG rather than a bitmap: the browser rasterises the vectors at whatever
 * resolution the target has, which is what makes the same strokes come out sharp on a phone
 * screen and on the print head.
 */
function InkMark({
  ink, scale, originY, alt,
}: { ink: Ink; scale: number; originY: number; alt: string }) {
  // scale and originY are the slip's, not this line's: sizing each line to its own box is what
  // printed a short word as large as a tall one.
  // Grown by the pen's overhang, so the stroke sits inside its own box rather than hanging out
  // of it. This one is saved by `overflow: visible` below, but a box that does not contain what
  // is drawn in it also mis-measures the layout around it.
  const box = inkBounds(ink);
  const bleed = INK_BLEED / scale;
  const viewW = Math.max(1, box.maxX - box.minX) + 2 * bleed;
  const viewH = Math.max(1, box.maxY - originY) + 2 * bleed;
  return (
    <svg
      width={dots(viewW * scale)}
      height={dots(viewH * scale)}
      viewBox={(box.minX - bleed) + ' ' + (originY - bleed) + ' ' + viewW + ' ' + viewH}
      preserveAspectRatio="xMinYMid meet"
      style={{ display: 'block', overflow: 'visible' }}
      aria-label={alt}
    >
      <path
        d={inkToSvgPath(ink)}
        fill="none"
        stroke="#000"
        // Stroke width is in ink units, so it has to be divided back out by the fitted scale to
        // land on the paper at a predictable thickness.
        strokeWidth={INK_STROKE_DOTS / scale}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * The receipt, rendered from the shared document model. Used for the on-screen preview and,
 * through a portal into #print-root, for the page the printer actually receives.
 *
 * On screen the frame is measured and one dot becomes a fraction of its width, so a 58mm and an
 * 80mm receipt are each drawn to their own scale rather than one being squeezed into the other's
 * width. For the print copy nothing is set inline: the injected `@media print` rule supplies
 * `--dot` in millimetres, and an inline pixel value here would override it.
 */
export function ReceiptView({
  doc,
  forPrint = false,
  inkAlt = 'handwritten item description',
}: {
  doc: ReceiptDoc;
  forPrint?: boolean;
  inkAlt?: string;
}) {
  /**
   * The outer box is measured; the paper inside it is sized. Keeping those two jobs on separate
   * elements matters: when the measured element also carried the max-width derived from that
   * measurement, the two fed each other and settled on a width one padding too wide, so the
   * amount column hung off the edge of the paper.
   */
  const outer = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const [available, setAvailable] = useState(0);

  useEffect(() => {
    if (forPrint) return;
    const box = outer.current;
    if (!box || typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      // The paper's own border and padding are fixed in CSS and do not depend on the dot size,
      // so taking them off the container's width is safe to do here.
      const paper = frame.current;
      let chrome = 0;
      if (paper) {
        const style = getComputedStyle(paper);
        chrome =
          parseFloat(style.paddingLeft || '0') + parseFloat(style.paddingRight || '0') +
          parseFloat(style.borderLeftWidth || '0') + parseFloat(style.borderRightWidth || '0');
      }
      setAvailable(Math.max(0, box.clientWidth - chrome));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    measure();
    return () => observer.disconnect();
  }, [forPrint]);

  // About 0.9 screen pixels per dot when there is room, so the wider roll also looks wider.
  const target = doc.width * 0.9;
  const width = available > 0 ? Math.min(available, target) : target;

  return (
    <div className="receipt-outer" ref={outer}>
      <div
        className={'receipt-frame' + (forPrint ? ' for-print' : '')}
        ref={frame}
        style={forPrint ? undefined : { ['--dot' as string]: width / doc.width + 'px' }}
      >
        <div className="receipt" style={{ width: dots(doc.width) }}>
        {doc.rows.map((row, i) => {
          if (row.t === 'space') return <div key={i} style={{ height: dots(row.h) }} />;
          if (row.t === 'sep') return <div key={i} className="r-sep" />;
          if (row.t === 'qr') {
            const n = row.bits.length;
            let d = '';
            row.bits.forEach((bits, r) => {
              for (let c = 0; c < bits.length; c++) if (bits[c] === '1') d += 'M' + c + ' ' + r + 'h1v1h-1z';
            });
            if (row.side && row.side.length) {
              // A label: the code at the left, the words beside it.
              return (
                <div key={i} style={{ display: 'flex', alignItems: 'center', gap: dots(8), padding: dots(row.quiet * row.dot) }}>
                  <svg viewBox={'0 0 ' + n + ' ' + n} shapeRendering="crispEdges"
                    style={{ width: dots(n * row.dot), height: dots(n * row.dot), display: 'block', flex: 'none' }}>
                    <path d={d} fill="#000" />
                  </svg>
                  <div style={{ minWidth: 0 }}>
                    {row.side.map((s, k) => <div key={k} style={textStyle(s.size, s.bold)}>{s.text}</div>)}
                  </div>
                </div>
              );
            }
            return (
              <div key={i} style={{ padding: dots(row.quiet * row.dot) + ' 0', display: 'flex', justifyContent: 'center' }}>
                <svg viewBox={'0 0 ' + n + ' ' + n} shapeRendering="crispEdges"
                  style={{ width: dots(n * row.dot), height: dots(n * row.dot), display: 'block' }}>
                  <path d={d} fill="#000" />
                </svg>
              </div>
            );
          }
          if (row.t === 'bars') {
            let d = '';
            for (let c = 0; c < row.modules.length; c++) if (row.modules[c] === '1') d += 'M' + c + ' 0h1v1h-1z';
            return (
              <div key={i} style={{ display: 'flex', justifyContent: 'center' }}>
                <svg viewBox={'0 0 ' + row.modules.length + ' 1'} preserveAspectRatio="none" shapeRendering="crispEdges"
                  style={{ width: dots(row.modules.length * row.module), height: dots(row.h), display: 'block' }}>
                  <path d={d} fill="#000" />
                </svg>
              </div>
            );
          }

          if (row.t === 'center') {
            return (
              <div key={i} className="r-center" style={textStyle(row.size ?? 22, row.bold)}>
                {row.text}
              </div>
            );
          }

          if (row.t === 'kv') {
            return (
              <div key={i} className="r-kv" style={textStyle(row.size ?? 22, row.bold)}>
                <span>{row.left}</span>
                <span>{row.right}</span>
              </div>
            );
          }

          if (row.t === 'ink') {
            return (
              <div key={i} className="r-item r-item-ink" style={textStyle(24)}>
                <span>{row.no}</span>
                <span className="r-name">
                  {/* A typed row carries its tick inside the name; handwriting has none to put
                      it in, so it is drawn beside the writing. The row rather than the bare text
                      node: InkMark is a block, and a block after inline text breaks the line, so
                      the tick used to render above the writing instead of next to it. */}
                  <span className="r-ink-line">
                    {row.given ? <span>{GIVEN_MARK}</span> : null}
                    {/* A continued line keeps the tick's room, flush with the line above it. */}
                    {!row.given && row.markSlot ? <span style={{ visibility: 'hidden' }}>{GIVEN_MARK}</span> : null}
                    <InkMark ink={row.ink} scale={row.scale} originY={row.originY} alt={inkAlt} />
                  </span>
                  {row.note ? (
                    <span className="r-note" style={{ display: 'block', fontSize: dots(18) }}>
                      {row.note}
                    </span>
                  ) : null}
                </span>
                <span className="r-amount">{row.amount}</span>
              </div>
            );
          }

          return (
            <div key={i} className="r-item" style={textStyle(24)}>
              <span>{row.no}</span>
              {/* Only the column heading carries an indent, so the word sits over the item
                  names rather than over the tick in front of them. */}
              <span className="r-name" style={row.indent ? { paddingLeft: dots(row.indent) } : undefined}>
                {row.name}
                {row.note ? (
                  <span className="r-note" style={{ display: 'block', fontSize: dots(18) }}>
                    {row.note}
                  </span>
                ) : null}
              </span>
              <span className="r-amount">{row.amount}</span>
            </div>
          );
          })}
        </div>
      </div>
    </div>
  );
}
