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
  /** Called with fraction `x` (0-1) across bar `index` when a bar is clicked (and whether
   *  Shift was held). Omit to disable. */
  onBarClick?: (index: number, x: number, shift: boolean) => void;
  /** Tooltip for clickable bars. */
  clickTitle?: string;
  /** Beat to highlight (for the note editor), if it is on this page. */
  selected?: { bar: number; beat: number | null };
  /** Range of bars selected (first and last index), if several are. */
  range?: [number, number];
  registerCursor?: (page: number, target: CursorTarget | null) => void;
}

/** Displays one rasterised page with an SVG overlay in page-pixel coordinates.
 *  The overlay scales with the canvas, so everything drawn on it (layout, parsed notes,
 *  playback cursor) uses the same coordinates as layout detection. */
export const PageView = memo(function PageView({ page, systems, bars, showLayout, showNotes, onBarClick, clickTitle, selected, range, registerCursor }: Props) {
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
              {b.problem && <ProblemBar bar={b} system={s} />}
              {showNotes && b.bar && <ParsedNotes bar={b} system={s} />}
              {range && b.index >= range[0] && b.index <= range[1] ? (
                <SelectedBeat bar={b} system={s} beat={null} />
              ) : (
                selected?.bar === b.index && <SelectedBeat bar={b} system={s} beat={selected.beat} />
              )}
            </g>
          );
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
 *  their string line, and each beat's duration in the rhythm row. */
function ParsedNotes({ bar, system: s }: { bar: ScoreBar; system: SystemRef }) {
  const sp = s.spacing;
  const durY = s.lines[5] + sp * 1.1;
  return (
    <g className="parsed" fontSize={sp * 0.72}>
      {bar.bar!.beats.map((beat, i) => {
        const x = bar.x0 + beat.x * (bar.x1 - bar.x0);
        const dur =
          `${beat.duration}${'.'.repeat(beat.dots)}` + (beat.tuplet ? `ₜ${beat.tuplet.n}` : '') + (beat.rest ? ' R' : '');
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
}
