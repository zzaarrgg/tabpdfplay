import { memo, useEffect, useRef, type MouseEvent } from 'react';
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
  /** Tooltip for clickable bars. */
  clickTitle?: string;
  /** Beat to highlight (for the note editor), if it is on this page. */
  selected?: { bar: number; beat: number | null };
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
export const PageView = memo(function PageView({ page, systems, bars, showLayout, showNotes, showEdited, onBarClick, clickTitle, selected, range, taps, registerCursor, onReview }: Props) {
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

  const click = (b: ScoreBar) => (e: MouseEvent<SVGGElement>) => {
    const svg = svgRef.current;
    const ctm = svg?.getScreenCTM();
    if (!onBarClick || !svg || !ctm) return;
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm.inverse());
    onBarClick(b.index, (p.x - b.x0) / (b.x1 - b.x0), e.shiftKey);
  };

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
            <g key={b.index} className={onBarClick ? 'seekable' : undefined} onClick={onBarClick ? click(b) : undefined}>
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
              {b.tapped && <TapMark x={b.x0} system={s} />}
              {b.problem && <ProblemBar bar={b} system={s} />}
              {b.review && <LowConfidenceBar bar={b} system={s} onReview={onReview} />}
              {(showNotes || (showEdited && !s.fromScore)) && b.bar && <ParsedNotes bar={b} system={s} />}
              {range && b.index >= range[0] && b.index <= range[1] ? (
                <SelectedBeat bar={b} system={s} beat={null} />
              ) : (
                selected?.bar === b.index && <SelectedBeat bar={b} system={s} beat={selected.beat} />
              )}
            </g>
          );
        })}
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

/** Outline around the beat being edited (or the whole bar if it has no beats). */
function SelectedBeat({ bar, system: s, beat }: { bar: ScoreBar; system: SystemRef; beat: number | null }) {
  const sp = s.spacing;
  const b = beat === null ? null : bar.bar?.beats[beat];
  const x = b ? bar.x0 + b.x * (bar.x1 - bar.x0) - sp * 0.6 : bar.x0 + 2;
  const w = b ? sp * 2.1 : bar.x1 - bar.x0 - 4;
  return (
    <rect
      className="selected-beat"
      x={x}
      y={s.lines[0] - sp * 0.8}
      width={w}
      height={s.lines[5] - s.lines[0] + sp * 2.2}
      rx={sp * 0.3}
    />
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
