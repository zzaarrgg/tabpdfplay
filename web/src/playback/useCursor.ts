/**
 * Draws the playback cursor on the page overlays. Runs a requestAnimationFrame loop that
 * moves SVG elements directly instead of re-rendering React every frame.
 */
import { useCallback, useEffect, useRef, type RefObject } from 'react';
import type { SystemRef } from '../ingest/analyse';
import { cursorAt, ticksPerMs, type Timeline } from './timeline';
import type { LivePosition } from './usePlayer';

export interface CursorTarget {
  svg: SVGSVGElement;
  line: SVGLineElement;
  bar: SVGRectElement;
}

/** Never estimate more than this far past the last position the player reported. */
const MAX_EXTRAPOLATE_MS = 300;

/** The playback position now: the last one reported, carried on by the time since. */
export function liveTick(timeline: Timeline, pos: LivePosition): number {
  if (!pos.playing) return pos.tick;
  const elapsed = Math.min(performance.now() - pos.at, MAX_EXTRAPOLATE_MS);
  return pos.tick + elapsed * ticksPerMs(timeline, pos.tick, pos.speed);
}

export function useCursor(
  timeline: Timeline,
  live: RefObject<LivePosition>,
  systems: SystemRef[],
  scroller: RefObject<HTMLElement | null>,
) {
  const targets = useRef(new Map<number, CursorTarget>());
  const register = useCallback((page: number, target: CursorTarget | null) => {
    if (target) targets.current.set(page, target);
    else targets.current.delete(page);
  }, []);

  useEffect(() => {
    if (!timeline.bars.length) return;
    const systemByIndex = new Map(systems.map((s) => [s.index, s]));
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let frame = 0;
    let lastKey = '';
    let lastSystem = -1;
    let lastSeeks = live.current.seeks;

    const tick = () => {
      frame = requestAnimationFrame(tick);
      const pos = live.current;
      const cursor = cursorAt(timeline, Math.min(liveTick(timeline, pos), timeline.endTick));
      if (!cursor) return;
      const sys = systemByIndex.get(cursor.bar.system);
      if (!sys) return;

      const key = `${cursor.bar.index}:${cursor.x.toFixed(1)}`;
      if (key !== lastKey) {
        lastKey = key;
        const pad = sys.spacing * 0.7;
        const y0 = sys.lines[0] - pad;
        const y1 = sys.lines[5] + pad;
        for (const [page, el] of targets.current) {
          const here = page === cursor.bar.page;
          el.line.style.visibility = el.bar.style.visibility = here ? 'visible' : 'hidden';
          if (!here) continue;
          setAttrs(el.line, { x1: cursor.x, x2: cursor.x, y1: y0, y2: y1, 'stroke-width': Math.max(2, sys.spacing * 0.18) });
          setAttrs(el.bar, { x: cursor.bar.x0, y: y0, width: cursor.bar.x1 - cursor.bar.x0, height: y1 - y0 });
        }
      }

      // Keep the current line in view while playing, and after any seek.
      const seeked = pos.seeks !== lastSeeks;
      if (seeked || (pos.playing && sys.index !== lastSystem)) {
        lastSeeks = pos.seeks;
        lastSystem = sys.index;
        const el = targets.current.get(cursor.bar.page);
        if (el && scroller.current) scrollIntoView(scroller.current, el.svg, sys, reduceMotion);
      }
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [timeline, systems, live, scroller]);

  return register;
}

function setAttrs(el: SVGElement, attrs: Record<string, number>) {
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
}

/** Scroll so the whole system is visible, leaving some room above it. */
function scrollIntoView(scroller: HTMLElement, svg: SVGSVGElement, sys: SystemRef, instant: boolean) {
  const view = svg.viewBox.baseVal;
  const rect = svg.getBoundingClientRect();
  if (!view.height || !rect.height) return;
  const scale = rect.height / view.height;
  const top = rect.top + sys.bbox.y * scale;
  const bottom = rect.top + (sys.bbox.y + sys.bbox.h) * scale;
  const box = scroller.getBoundingClientRect();
  if (top >= box.top + 8 && bottom <= box.bottom - 8) return;
  scroller.scrollBy({ top: top - box.top - box.height * 0.15, behavior: instant ? 'auto' : 'smooth' });
}
