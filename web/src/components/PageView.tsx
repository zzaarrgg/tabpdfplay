import { memo, useEffect, useRef, useState, type MouseEvent, type PointerEvent } from 'react';
import { nearestBeat } from '../editor/edits';
import type { Page } from '../ingest/loadFile';
import type { SystemRef } from '../ingest/analyse';
import type { ScoreBar } from '../model/score';
import type { CursorTarget } from '../playback/useCursor';

interface Props {
  page: Page;
  systems: SystemRef[];
  /** Bars on this page. */
  bars: ScoreBar[];
  showLayout: boolean;
  showNotes: boolean;
  /** In edit mode: show the notes on images and PDFs anyway, as the picture can't show edits.
   *  Recordings and score files are drawn with theirs. */
  showEdited?: boolean;
  /** Called with fraction `x` (0-1) across bar `index` when a bar is clicked (and whether
   *  Shift was held). Omit to disable. */
  onBarClick?: (index: number, x: number, shift: boolean) => void;
  /** Double-click: fraction `x` across bar `index`, and the string (1 = top line) nearest. */
  onBarDoubleClick?: (index: number, x: number, string: number) => void;
  /** Right-click: fraction `x` across bar `index`, and where on the screen. */
  onBarMenu?: (index: number, x: number, at: { x: number; y: number }) => void;
  /** Tooltip for clickable bars. */
  clickTitle?: string;
  /** Beat (and note) to highlight for editing, if it is on this page. */
  selected?: { bar: number; beat: number | null; string?: number };
  /** Bars edited, which are tinted. */
  edited?: Set<number>;
  /** Bars whose starting bar line can be dragged (recordings), and where one was dropped:
   *  on fraction `x` across bar `to`. */
  movable?: Set<number>;
  onBarLineDrop?: (from: number, to: number, x: number) => void;
  /** Range of bars selected (first and last index), if several are. */
  range?: [number, number];
  /** Bar starts just tapped, not yet drawn as bar lines: page x and line of tab. */
  taps?: { x: number; system: number }[];
  registerCursor?: (page: number, target: CursorTarget | null) => void;
  /** A low-confidence bar's buttons: have Claude check it, or accept it as read. */
  onReview?: (index: number, action: 'check' | 'accept') => void;
}

/** Displays one rasterised page with an SVG overlay in page-pixel coordinates.
 *  The overlay scales with the canvas, so everything drawn on it (layout, parsed notes,
 *  playback cursor) uses the same coordinates as layout detection. */
export const PageView = memo(function PageView({
  page,
  systems,
  bars,
  showLayout,
  showNotes,
  showEdited,
  onBarClick,
  onBarDoubleClick,
  onBarMenu,
  clickTitle,
  selected,
  edited,
  movable,
  onBarLineDrop,
  range,
  taps,
  registerCursor,
  onReview,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const lineRef = useRef<SVGLineElement>(null);
  const barRef = useRef<SVGRectElement>(null);
  const { width, height } = page.canvas;

  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    el.width = width;
    el.height = height;
    el.getContext('2d')!.drawImage(page.canvas, 0, 0);
  }, [page, width, height]);

  useEffect(() => {
    if (!registerCursor || !svgRef.current || !lineRef.current || !barRef.current) return;
    registerCursor(page.index, { svg: svgRef.current, line: lineRef.current, bar: barRef.current });
    return () => registerCursor(page.index, null);
  }, [registerCursor, page.index]);

  const systemByIndex = new Map(systems.map((s) => [s.index, s]));

  /** A point on the screen in page pixels. */
  const toPage = (e: { clientX: number; clientY: number }) => {
    const ctm = svgRef.current?.getScreenCTM();
    return ctm ? new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm.inverse()) : null;
  };
  const click = (b: ScoreBar) => (e: MouseEvent<SVGGElement>) => {
    // The second click of a double-click (which chooses a note) doesn't play from there
    // again; Shift-clicks (choosing bars) all count.
    const p = toPage(e);
    if (onBarClick && p && (e.detail < 2 || e.shiftKey)) onBarClick(b.index, (p.x - b.x0) / (b.x1 - b.x0), e.shiftKey);
  };
  const doubleClick = (b: ScoreBar, s: SystemRef) => (e: MouseEvent<SVGGElement>) => {
    const p = toPage(e);
    if (!onBarDoubleClick || !p) return;
    let string = 1;
    s.lines.forEach((y, i) => {
      if (Math.abs(p.y - y) < Math.abs(p.y - s.lines[string - 1])) string = i + 1;
    });
    onBarDoubleClick(b.index, (p.x - b.x0) / (b.x1 - b.x0), Math.min(6, string));
  };
  const menu = (b: ScoreBar) => (e: MouseEvent<SVGGElement>) => {
    const p = toPage(e);
    if (!onBarMenu || !p) return;
    e.preventDefault();
    onBarMenu(b.index, (p.x - b.x0) / (b.x1 - b.x0), { x: e.clientX, y: e.clientY });
  };

  // Dragging a bar line onto a beat: the line is drawn at the beat nearest the pointer.
  const [drag, setDrag] = useState<{ from: number; to: ScoreBar | null; x: number; at: number } | null>(null);
  const dragged = useRef(false);
  const barAt = (p: DOMPoint) =>
    bars.find((b) => {
      const s = systemByIndex.get(b.system);
      return s && p.x >= b.x0 && p.x < b.x1 && p.y >= s.lines[0] - s.spacing * 2 && p.y <= s.lines[5] + s.spacing * 2;
    }) ?? null;
  const dragTo = (e: PointerEvent<SVGRectElement>, from: number) => {
    const p = toPage(e);
    if (!p) return;
    const to = barAt(p);
    const x = to ? (p.x - to.x0) / (to.x1 - to.x0) : 0;
    const beat = to && nearestBeat(to.bar, x);
    const at = to ? (beat === null ? to.x0 : to.x0 + to.bar!.beats[beat].x * (to.x1 - to.x0)) : 0;
    setDrag({ from, to, x, at });
  };
  const handle = (b: ScoreBar, s: SystemRef) => (
    <rect
      className="bar-line-handle"
      x={b.x0 - s.spacing * 0.35}
      y={s.lines[0] - s.spacing * 0.5}
      width={s.spacing * 0.7}
      height={s.lines[5] - s.lines[0] + s.spacing}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.stopPropagation();
        e.currentTarget.setPointerCapture(e.pointerId);
        dragged.current = false;
        dragTo(e, b.index);
      }}
      onPointerMove={(e) => {
        if (!drag) return;
        dragged.current = true;
        dragTo(e, drag.from);
      }}
      onPointerUp={() => {
        if (drag && dragged.current && drag.to && onBarLineDrop) onBarLineDrop(drag.from, drag.to.index, drag.x);
        setDrag(null);
      }}
      onPointerCancel={() => setDrag(null)}
      // A drag isn't a click (which plays from the bar).
      onClick={(e) => dragged.current && e.stopPropagation()}
    >
      <title>Drag this bar line onto the note the bar should start with</title>
    </rect>
  );

  return (
    <div className="page">
      <canvas ref={canvasRef} />
      <svg ref={svgRef} className="overlay" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none">
        {showLayout && systems.map((s) => <LayoutDebug key={s.index} system={s} />)}
        <rect ref={barRef} className="cursor-bar" style={{ visibility: 'hidden' }} />
        {bars.map((b) => {
          const s = systemByIndex.get(b.system);
          if (!s) return null;
          return (
            <g
              key={b.index}
              className={onBarClick ? 'seekable' : undefined}
              onClick={onBarClick ? click(b) : undefined}
              onDoubleClick={onBarDoubleClick ? doubleClick(b, s) : undefined}
              onContextMenu={onBarMenu ? menu(b) : undefined}
            >
              {onBarClick && (
                <rect
                  className="hit"
                  x={b.x0}
                  y={s.lines[0] - s.spacing}
                  width={b.x1 - b.x0}
                  height={s.lines[5] - s.lines[0] + s.spacing * 2}
                >
                  <title>{`${clickTitle ?? 'Play from here'} (bar ${b.bar?.number ?? b.index + 1})`}</title>
                </rect>
              )}
              {edited?.has(b.index) && <EditedBar bar={b} system={s} />}
              {b.tapped && <TapMark x={b.x0} system={s} />}
              {b.problem && <ProblemBar bar={b} system={s} />}
              {b.review && <LowConfidenceBar bar={b} system={s} onReview={onReview} />}
              {(showNotes || (showEdited && !s.fromScore)) && b.bar && <ParsedNotes bar={b} system={s} />}
              {range && b.index >= range[0] && b.index <= range[1] ? (
                <SelectedBeat bar={b} system={s} beat={null} />
              ) : (
                selected?.bar === b.index && <SelectedBeat bar={b} system={s} beat={selected.beat} string={selected.string} />
              )}
              {movable?.has(b.index) && onBarLineDrop && handle(b, s)}
            </g>
          );
        })}
        {drag?.to && (() => {
          const s = systemByIndex.get(drag.to.system);
          return s && <line className="bar-line-drag" x1={drag.at} x2={drag.at} y1={s.lines[0] - s.spacing * 0.5} y2={s.lines[5] + s.spacing * 0.5} />;
        })()}
        {taps?.map((t, i) => {
          const s = systemByIndex.get(t.system);
          return s && <TapMark key={i} x={t.x} system={s} line />;
        })}
        <line ref={lineRef} className="cursor-line" style={{ visibility: 'hidden' }} />
      </svg>
    </div>
  );
});

function LayoutDebug({ system: s }: { system: SystemRef }) {
  const top = s.lines[0];
  const bottom = s.lines[5];
  return (
    <g className="layout-debug">
      <rect className="system" x={s.bbox.x + 1} y={s.bbox.y} width={s.bbox.w - 2} height={s.bbox.h} />
      {s.bars.map((b, i) => (
        <g key={i}>
          <rect className={`bar ${i % 2 ? 'odd' : 'even'}`} x={b.x0} y={top} width={b.x1 - b.x0} height={bottom - top} />
          <text x={b.x0 + 4} y={bottom - 4}>
            {s.firstBar + i + 1}
          </text>
        </g>
      ))}
    </g>
  );
}

/** A bar start the user tapped: a small pointer under the tab (the bar number is above it),
 *  and a line until it's drawn. */
function TapMark({ x, system: s, line }: { x: number; system: SystemRef; line?: boolean }) {
  const sp = s.spacing;
  const y = s.lines[5] + sp * 0.15;
  return (
    <g className="tap-mark">
      <path d={`M${x - sp * 0.35} ${y + sp * 0.55}h${sp * 0.7}L${x} ${y}z`}>
        <title>You tapped this bar start</title>
      </path>
      {line && <line x1={x} x2={x} y1={s.lines[0]} y2={s.lines[5]} strokeWidth={Math.max(2, sp * 0.15)} />}
    </g>
  );
}

/** Outline around the beat being edited (or the whole bar if it has no beats), and a box
 *  on the string being typed on. */
function SelectedBeat({ bar, system: s, beat, string }: { bar: ScoreBar; system: SystemRef; beat: number | null; string?: number }) {
  const sp = s.spacing;
  const b = beat === null ? null : bar.bar?.beats[beat];
  const x = b ? bar.x0 + b.x * (bar.x1 - bar.x0) - sp * 0.6 : bar.x0 + 2;
  const w = b ? sp * 2.1 : bar.x1 - bar.x0 - 4;
  const y = string && s.lines[string - 1];
  return (
    <>
      <rect className="selected-beat" x={x} y={s.lines[0] - sp * 0.8} width={w} height={s.lines[5] - s.lines[0] + sp * 2.2} rx={sp * 0.3} />
      {y !== undefined && (
        <rect className="selected-note" x={b ? x + sp * 0.1 : bar.x0 + sp * 0.2} y={y - sp * 0.55} width={sp * 1.9} height={sp * 1.1} rx={sp * 0.2} />
      )}
    </>
  );
}

/** A faint tint on a bar the user edited. */
function EditedBar({ bar, system: s }: { bar: ScoreBar; system: SystemRef }) {
  return (
    <rect className="edited-bar" x={bar.x0 + 1} y={s.lines[0] - s.spacing * 0.4} width={bar.x1 - bar.x0 - 2} height={s.lines[5] - s.lines[0] + s.spacing * 0.8}>
      <title>You edited this bar</title>
    </rect>
  );
}

/** Amber outline around a bar the reader was unsure of, with buttons above it to have
 *  Claude check it or to accept it as read. */
function LowConfidenceBar({
  bar,
  system: s,
  onReview,
}: {
  bar: ScoreBar;
  system: SystemRef;
  onReview?: (index: number, action: 'check' | 'accept') => void;
}) {
  const sp = s.spacing;
  const pad = sp * 0.35;
  const h = sp * 1.1;
  const y = s.lines[0] - sp * 2.6;
  const checking = bar.review === 'checking';
  const label = `Bar ${bar.bar?.number ?? bar.index + 1}`;
  const button = (x: number, w: number, text: string, title: string, action: 'check' | 'accept') => (
    <g
      className="review-button"
      onClick={(e) => {
        e.stopPropagation();
        onReview?.(bar.index, action);
      }}
    >
      <rect x={x} y={y} width={w} height={h} rx={h * 0.25} />
      <text x={x + w / 2} y={y + h * 0.72} textAnchor="middle" fontSize={sp * 0.62}>
        {text}
      </text>
      <title>{`${label}: ${title}`}</title>
    </g>
  );
  return (
    <g className="low-confidence">
      <rect
        className="outline"
        x={bar.x0 + 3}
        y={s.lines[0] - pad}
        width={bar.x1 - bar.x0 - 6}
        height={s.lines[5] - s.lines[0] + pad * 2}
        rx={4}
      >
        <title>{`${label} was read with ${Math.round((bar.confidence ?? 0) * 100)}% confidence`}</title>
      </rect>
      {checking ? (
        <text className="review-status" x={bar.x0 + 6} y={y + h * 0.72} fontSize={sp * 0.62}>
          Claude is checking…
        </text>
      ) : (
        onReview && (
          <>
            {button(bar.x0 + 4, sp * 4.2, 'Ask Claude', 'send this bar to Claude to check', 'check')}
            {button(bar.x0 + 4 + sp * 4.5, sp * 3.2, 'Accept', 'keep it as read', 'accept')}
          </>
        )
      )}
    </g>
  );
}

function ProblemBar({ bar, system: s }: { bar: ScoreBar; system: SystemRef }) {
  const pad = s.spacing * 0.5;
  return (
    <rect
      className="problem"
      x={bar.x0 + 2}
      y={s.lines[0] - pad}
      width={bar.x1 - bar.x0 - 4}
      height={s.lines[5] - s.lines[0] + pad * 2}
      rx={4}
    >
      <title>{`Bar ${bar.bar?.number ?? bar.index + 1}: ${bar.problem}`}</title>
    </rect>
  );
}

/** Draws what was parsed so it can be compared with the image: fret numbers just above
 *  their string line, each beat's duration in the rhythm row, and a time signature above
 *  the start of its bar (an image keeps the one printed on it). Bars that look the same are
 *  skipped, as an edit makes a new score of every bar. */
const ParsedNotes = memo(function ParsedNotes({ bar, system: s }: { bar: ScoreBar; system: SystemRef }) {
  const sp = s.spacing;
  const durY = s.lines[5] + sp * 1.1;
  return (
    <g className="parsed" fontSize={sp * 0.72}>
      {bar.bar!.timeSignature && (
        <text className="time" x={bar.x0 + sp * 1.3} y={s.lines[0] - sp * 0.3} fontSize={sp * 0.95}>
          {bar.bar!.timeSignature.join('/')}
        </text>
      )}
      {bar.bar!.beats.map((beat, i) => {
        const x = bar.x0 + beat.x * (bar.x1 - bar.x0);
        const dur =
          beat.grace ? 'g' : `${beat.duration}${'.'.repeat(beat.dots)}` + (beat.tuplet ? `ₜ${beat.tuplet.n}` : '') + (beat.rest ? ' R' : '');
        return (
          <g key={i}>
            {beat.notes.map((n) => (
              <text key={n.string} className="fret" x={x + sp * 0.35} y={s.lines[n.string - 1] - sp * 0.18}>
                {(n.dead ? 'x' : n.fret) + (n.tie ? '⁀' : '') + (n.legato ? 'ʰ' : '') + (n.slide !== 'none' ? '/' : '') + (n.bend ? '↑' : '')}
              </text>
            ))}
            <text className="dur" x={x} y={durY} textAnchor="middle">
              {dur}
            </text>
          </g>
        );
      })}
    </g>
  );
}, (a, b) => looks(a) === looks(b));

const looks = ({ bar, system }: { bar: ScoreBar; system: SystemRef }) => JSON.stringify([bar.x0, bar.x1, bar.bar, system.lines, system.spacing]);
