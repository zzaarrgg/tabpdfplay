import { useEffect, useState } from 'react';
import { GUITAR_PROGRAMS } from '../playback/toAlphaTab';
import { clampBpm, type Hear, type PlayerControls, type PlayerState } from '../playback/usePlayer';

interface Props {
  state: PlayerState;
  controls: PlayerControls;
  bpm: number;
  onBpm(bpm: number): void;
  program: number;
  onProgram(program: number): void;
  /** Bar number to show for each bar index (printed number if known). */
  barLabel(index: number): string;
  /** What's heard, when there's a recording to hear instead of the tab. */
  hear?: { value: Hear; onChange(hear: Hear): void };
  loopBars: number;
  onLoopBars(bars: number): void;
  /** Tapping the first beat of bars, when there's a recording. */
  taps?: {
    onTap(): void;
    /** Taps not yet applied (playing), and whether there are any applied ones. */
    waiting: number;
    any: boolean;
    /** Why the last tap did nothing, if so. */
    problem: string | null;
    onUndo?(): void;
    onClear(): void;
  };
}

const LOOP_CHOICES = [0, 1, 2, 4, 8];

export function Transport({ state, controls, bpm, onBpm, program, onProgram, barLabel, hear, loopBars, onLoopBars, taps }: Props) {
  const disabled = !state.ready || state.barCount === 0;
  // Let the user type freely; apply on Enter / blur.
  const [draft, setDraft] = useState(String(bpm));
  useEffect(() => setDraft(String(bpm)), [bpm]);

  const commit = () => {
    const n = Number(draft);
    if (Number.isFinite(n) && n > 0) onBpm(clampBpm(n));
    else setDraft(String(bpm));
  };
  const step = (dir: 1 | -1, big: boolean) => onBpm(clampBpm(bpm + dir * (big ? 5 : 1)));

  // Keyboard: space = play/pause, arrows = bars, Home/End. Ignored while typing in a field.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (disabled || t.closest('input, select, textarea, button') || e.metaKey || e.ctrlKey || e.altKey) return;
      const actions: Record<string, () => void> = {
        ' ': controls.playPause,
        ArrowLeft: controls.prevBar,
        ...(hear && { t: () => hear.onChange(hear.value === 'tab' ? 'recording' : 'tab') }),
        ArrowRight: controls.nextBar,
        Home: controls.toStart,
        End: controls.toEnd,
        // Holding the key down is one tap.
        ...(taps && { b: () => !e.repeat && taps.onTap() }),
      };
      const act = actions[e.key.length === 1 ? e.key.toLowerCase() : e.key];
      if (act) {
        e.preventDefault();
        act();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [controls, disabled, hear, taps]);

  return (
    <div className="transport" role="toolbar" aria-label="Playback">
      <div className="transport-buttons">
        <IconButton label="Start (Home)" onClick={controls.toStart} disabled={disabled}>
          <path d="M6 5h2v14H6zM20 5v14L9 12z" />
        </IconButton>
        <IconButton label="Back a bar (←)" onClick={controls.prevBar} disabled={disabled}>
          <path d="M11 5v14L2 12zM21 5v14l-9-7z" />
        </IconButton>
        <IconButton
          label={state.playing ? 'Pause (Space)' : 'Play (Space)'}
          onClick={controls.playPause}
          disabled={disabled}
          primary
        >
          {state.playing ? <path d="M6 5h4v14H6zM14 5h4v14h-4z" /> : <path d="M7 4v16l13-8z" />}
        </IconButton>
        <IconButton label="Forward a bar (→)" onClick={controls.nextBar} disabled={disabled}>
          <path d="M3 5v14l9-7zM13 5v14l9-7z" />
        </IconButton>
        <IconButton label="End (End)" onClick={controls.toEnd} disabled={disabled}>
          <path d="M16 5h2v14h-2zM4 5v14l11-7z" />
        </IconButton>
      </div>

      <span className="transport-pos" aria-live="off">
        {formatTime(state.timeMs)} / {formatTime(state.endMs)}
        <span className="muted">
          {' '}· Bar {state.barCount ? barLabel(state.bar) : '–'}
        </span>
      </span>

      <label className="bpm">
        BPM
        <input
          type="text"
          inputMode="numeric"
          value={draft}
          onChange={(e) => setDraft(e.target.value.replace(/[^\d]/g, ''))}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit();
            if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
              e.preventDefault();
              step(e.key === 'ArrowUp' ? 1 : -1, e.shiftKey);
            }
          }}
          aria-label="Beats per minute"
        />
        <span className="bpm-steps">
          <button type="button" title="Faster (Shift: +5)" onClick={(e) => step(1, e.shiftKey)}>▲</button>
          <button type="button" title="Slower (Shift: −5)" onClick={(e) => step(-1, e.shiftKey)}>▼</button>
        </span>
      </label>

      {hear && (
        <span className="hear-switch" title="Hear the tab played, or the recording it was transcribed from (T switches)">
          <span className={hear.value === 'tab' ? 'on' : undefined} onClick={() => hear.onChange('tab')}>
            Tab
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={hear.value === 'recording'}
            aria-label="Hear the recording"
            className="switch"
            // Keep focus off the switch, so Space keeps meaning play/pause.
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => hear.onChange(hear.value === 'tab' ? 'recording' : 'tab')}
          >
            <span className="knob" />
          </button>
          <span className={hear.value === 'recording' ? 'on' : undefined} onClick={() => hear.onChange('recording')}>
            Recording
          </span>
        </span>
      )}

      <label className="instrument" title="Play a few bars over and over, from the bar under the cursor. Click another bar to play the loop from there">
        Loop
        <select value={loopBars} onChange={(e) => onLoopBars(Number(e.target.value))} disabled={disabled}>
          {LOOP_CHOICES.map((n) => (
            <option key={n} value={n}>
              {n === 0 ? 'Off' : `${n} bar${n === 1 ? '' : 's'}`}
            </option>
          ))}
        </select>
        {state.loop && (
          <span className="muted">
            {state.loop.from === state.loop.to ? `bar ${barLabel(state.loop.from)}` : `bars ${barLabel(state.loop.from)}–${barLabel(state.loop.to)}`}
          </span>
        )}
      </label>

      {taps && (
        <span className="bar-taps">
          <button
            type="button"
            className="button"
            disabled={disabled}
            title="Press B (or this) on the first beat of each bar while it plays. Bars are redrawn when you pause: the ones you tapped and those after, up to your next bar start. While paused, it starts a bar exactly at the note under the cursor, or takes that away again. Notes and timing don't change"
            // Act on the press, not the release, and keep focus off the button.
            onMouseDown={(e) => {
              e.preventDefault();
              if (e.button === 0) taps.onTap();
            }}
            onKeyDown={(e) => {
              if (e.repeat || (e.key !== 'Enter' && e.key !== ' ')) return;
              e.preventDefault();
              taps.onTap();
            }}
          >
            Bar starts here (B)
          </button>
          {taps.problem && (
            <span className="error" role="alert">
              {taps.problem}
            </span>
          )}
          {taps.waiting > 0 ? (
            <span className="muted" role="status">
              {taps.waiting} tapped; pause to redraw
            </span>
          ) : (
            <>
              {taps.onUndo && (
                <button type="button" className="button" onClick={taps.onUndo} title="Undo the last change to the bar starts you tapped">
                  Undo taps
                </button>
              )}
              {taps.any && (
                <button type="button" className="button" onClick={taps.onClear} title="Forget every bar start you tapped: back to the bars as transcribed">
                  Clear taps
                </button>
              )}
            </>
          )}
        </span>
      )}

      <label className="instrument">
        Sound
        <select value={program} onChange={(e) => onProgram(Number(e.target.value))}>
          {GUITAR_PROGRAMS.map((p) => (
            <option key={p.program} value={p.program}>
              {p.name}
            </option>
          ))}
        </select>
      </label>

      {!state.ready && !state.error && <span className="muted">Loading sounds…</span>}
      {state.error && <span className="error">{state.error}</span>}
    </div>
  );
}

function IconButton(props: {
  label: string;
  onClick(): void;
  disabled: boolean;
  primary?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      className={`icon-button${props.primary ? ' primary' : ''}`}
      title={props.label}
      aria-label={props.label}
      // Clicking shouldn't move focus to the button, so Space keeps meaning play/pause.
      onMouseDown={(e) => e.preventDefault()}
      onClick={props.onClick}
      disabled={props.disabled}
    >
      <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true">
        {props.children}
      </svg>
    </button>
  );
}

function formatTime(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
