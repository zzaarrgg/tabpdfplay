/**
 * React hook wrapping alphaTab's player. alphaTab renders notation into a hidden element
 * (we show the user's own image instead) and plays it through its synthesizer.
 *
 * With a recording, it can instead play the recording itself ("hear: recording"): an
 * audio element plays it, and the position follows the recording through the beat times
 * the arranger found (recordingSync.ts), so the cursor, seeking, bar stepping and the
 * speed control work the same. A loop of a few bars works in both modes.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as alphaTab from '@coderline/alphatab';
import type { Score } from '../model/score';
import { applyVelocities, barAtTick, barStartTicks, DEFAULT_PROGRAM, toAlphaTab } from './toAlphaTab';
import { getMusicFontFamily } from '../ingest/scoreFile';
import { playableTime, tickToTime, timeToTick, type SyncMap } from './recordingSync';

/** A recording to play in step with its bars. */
export interface RecordingMedia {
  file: File;
  /** Score bar index of the recording's first bar. */
  firstBar: number;
  /** Each bar's beat times in the recording, then its end (see recordingSync.ts). */
  bars: number[][];
}

export type Hear = 'tab' | 'recording';

export interface PlayerOptions {
  media?: RecordingMedia;
  hear?: Hear;
  /** Loop this many bars, from where the loop was turned on or last moved to (playLoopFrom); 0 = no loop. */
  loopBars?: number;
  /** Play notes of recordings as loud as they were heard. */
  velocity?: boolean;
}

export interface PlayerState {
  /** Soundfont and MIDI are loaded. */
  ready: boolean;
  playing: boolean;
  /** Current position in ms and the total length (at the current speed). */
  timeMs: number;
  endMs: number;
  /** Index of the bar under the playback position. */
  bar: number;
  barCount: number;
  /** Current tick, for drawing the cursor. */
  tick: number;
  /** The bars looped (first and last index), if looping. */
  loop: { from: number; to: number } | null;
  error?: string;
}

export interface PlayerControls {
  playPause(): void;
  toStart(): void;
  toEnd(): void;
  prevBar(): void;
  nextBar(): void;
  seekBar(index: number): void;
  seekTick(tick: number): void;
  /** While looping, loop the same number of bars from this one instead, and play from its start. */
  playLoopFrom(bar: number): void;
  /** Play a single beat (for checking an edit by ear). */
  playBeat(bar: number, beat: number): void;
  /** Seconds into the recording for a tick, or null outside the recording's bars. */
  recordingTime(tick: number): number | null;
  /** Stop playing, and play the recording from `from` to `to` seconds (to compare a
   *  beat or bar with what was heard), at the speed set. */
  playRecordingSpan(from: number, to: number): void;
}

/** Live playback position, updated outside React so a cursor can animate every frame. */
export interface LivePosition {
  tick: number;
  /** performance.now() when `tick` was reported. */
  at: number;
  playing: boolean;
  /** alphaTab playback speed (1 = the score's own tempo). */
  speed: number;
  /** Bumped on every seek, so the view can scroll to a jumped-to line. */
  seeks: number;
}

const MIN_BPM = 20;
const MAX_BPM = 400;
/** Pressing "back" within this long of a bar's start goes to the previous bar instead. */
const BACK_GRACE_MS = 800;
/** Longest wait for the player to report the position it was put back to. */
const RESTORE_MS = 2000;
/** Longest wait for the player to load a changed score (a long one can take a while). */
const RELOAD_MS = 30000;
/** Ticks a restored position may be reported off by (tick <-> time rounding). */
const RESTORE_TOLERANCE = 30;

/** The music font family alphaTab registered for this page (used to draw score files). */
export const musicFont = { family: 'alphaTab' };

export function clampBpm(bpm: number): number {
  return Math.min(MAX_BPM, Math.max(MIN_BPM, Math.round(bpm)));
}

export function usePlayer(score: Score, bpm: number, program: number = DEFAULT_PROGRAM, opts: PlayerOptions = {}) {
  const { media, loopBars = 0 } = opts;
  const recordingMode = opts.hear === 'recording' && !!media;
  const hostRef = useRef<HTMLDivElement | null>(null);
  const apiRef = useRef<alphaTab.AlphaTabApi | null>(null);
  /** The score last given to the player. */
  const loadedRef = useRef<alphaTab.model.Score | null>(null);
  const startsRef = useRef<number[]>([]);
  const endsRef = useRef<number[]>([]);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const spanRef = useRef<HTMLAudioElement | null>(null);
  const spanFrame = useRef(0);
  /** Stop a stretch of the recording playing (playRecordingSpan). */
  const stopSpan = useCallback(() => {
    cancelAnimationFrame(spanFrame.current);
    spanRef.current?.pause();
  }, []);
  const modeRef = useRef(recordingMode);
  modeRef.current = recordingMode;
  const syncRef = useRef<SyncMap | null>(null);
  /** Looped ticks, [start, end), if looping. */
  const loopRef = useRef<{ start: number; end: number } | null>(null);
  /** After the score changes: the tick the player is being put back to. Loading the new
   *  score stops the player and sends it to the start, so its position reports are stale
   *  and ignored until it has loaded, been sent back (`sent`), and reports being there
   *  (or `until` passes). */
  const restoringRef = useRef<{ tick: number; sent: boolean; until: number } | null>(null);
  /** Whether a position report should be ignored, as the player is still being put back. */
  const stale = (tick: number) => {
    const r = restoringRef.current;
    if (!r) return false;
    const there = r.sent && Math.abs(tick - r.tick) <= RESTORE_TOLERANCE;
    if (there || performance.now() > r.until) {
      restoringRef.current = null;
      return false;
    }
    return true;
  };
  const liveRef = useRef<LivePosition>({ tick: 0, at: 0, playing: false, speed: 1, seeks: 0 });
  const [state, setState] = useState<PlayerState>({
    ready: false,
    playing: false,
    timeMs: 0,
    endMs: 0,
    bar: 0,
    barCount: 0,
    tick: 0,
    loop: null,
  });

  // Create the alphaTab instance once, on a hidden element that still has a layout width.
  useEffect(() => {
    const host = document.createElement('div');
    host.setAttribute('aria-hidden', 'true');
    Object.assign(host.style, { position: 'fixed', left: '-10000px', top: '0', width: '1000px' });
    document.body.appendChild(host);
    hostRef.current = host;

    const settings: alphaTab.json.SettingsJson = {
      core: { fontDirectory: '/font/' },
      player: {
        playerMode: alphaTab.PlayerMode.EnabledSynthesizer,
        soundFont: '/soundfont/sonivox.sf2',
        enableCursor: false,
        enableElementHighlighting: false,
        enableSeekToClick: false,
        scrollMode: alphaTab.ScrollMode.Off,
      },
    };
    const api = new alphaTab.AlphaTabApi(host, settings);
    apiRef.current = api;
    musicFont.family = getMusicFontFamily(api.settings) || musicFont.family;

    const live = liveRef.current;
    api.playerReady.on(() => setState((s) => ({ ...s, ready: true })));
    api.playerStateChanged.on((e) => {
      if (modeRef.current) return;
      const playing = e.state === alphaTab.synth.PlayerState.Playing;
      Object.assign(live, { playing, at: performance.now() });
      if (!stale(api.tickPosition)) live.tick = api.tickPosition;
      setState((s) => ({ ...s, playing }));
    });
    api.playerPositionChanged.on((e) => {
      if (modeRef.current || stale(e.currentTick)) return;
      // At the end of a loop the last report can be the start of the bar after it.
      const loop = loopRef.current;
      const tick = loop && live.playing && e.currentTick >= loop.end ? loop.end - 1 : e.currentTick;
      Object.assign(live, { tick, at: performance.now() });
      const bar = barAtTick(startsRef.current, tick);
      // Only re-render React when what the transport shows changes (bar or whole second).
      setState((s) =>
        s.bar === bar && Math.floor(s.timeMs / 1000) === Math.floor(e.currentTime / 1000) && s.endMs === e.endTime
          ? s
          : { ...s, timeMs: e.currentTime, endMs: e.endTime, tick, bar },
      );
    });
    api.playerFinished.on(() => {
      // Also reported each time round a loop, which carries on playing.
      if (modeRef.current || api.isLooping) return;
      live.playing = false;
      setState((s) => ({ ...s, playing: false }));
    });
    api.error.on((e) => setState((s) => ({ ...s, error: e.message })));
    // Notes of recordings at the velocity they were heard, when asked (toAlphaTab).
    api.midiLoad.on((file) => {
      if (loadedRef.current) applyVelocities(loadedRef.current, file);
    });

    return () => {
      api.destroy();
      host.remove();
      apiRef.current = null;
    };
  }, []);

  const currentTick = useCallback(() => (modeRef.current ? liveRef.current.tick : (apiRef.current?.tickPosition ?? 0)), []);

  // Rebuild alphaTab's score when ours changes (e.g. more lines parsed), keeping position.
  const velocity = !!opts.velocity;
  const atScore = useMemo(() => (score.bars.length ? toAlphaTab(score, { program, velocity }) : null), [score, program, velocity]);
  useEffect(() => {
    const api = apiRef.current;
    if (!api || !atScore) return;
    // Until the player has been put back where it was, its position reports are ignored
    // (see `restoringRef`).
    let keepTick = restoringRef.current?.tick ?? currentTick();
    // Carry on playing after an edit made while playing.
    const wasPlaying = !modeRef.current && api.playerState === alphaTab.synth.PlayerState.Playing;
    startsRef.current = barStartTicks(atScore);
    endsRef.current = atScore.masterBars.map((mb) => mb.start + mb.calculateDuration());
    // When the recording's bars were re-divided (bar starts tapped, bars deleted), stay at
    // the same moment of the recording rather than the same tick.
    const old = syncRef.current;
    if (old && media && old.bars !== media.bars && keepTick >= old.starts[old.firstBar]) {
      const sync = { firstBar: media.firstBar, bars: media.bars, starts: startsRef.current, ends: endsRef.current };
      const t = tickToTime(old, keepTick);
      keepTick = timeToTick(sync, playableTime(sync, t) ?? t);
    }
    const tick = Math.min(keepTick, endsRef.current[endsRef.current.length - 1] ?? 0);
    // With the recording playing, its own time sets the position.
    if (!modeRef.current || !liveRef.current.playing) Object.assign(liveRef.current, { tick, at: performance.now() });
    restoringRef.current = { tick, sent: false, until: performance.now() + RELOAD_MS };
    setState((s) => ({ ...s, barCount: atScore.masterBars.length, bar: barAtTick(startsRef.current, tick) }));
    let timer = 0;
    const restore = () => {
      api.midiLoaded.off(restore);
      // The player resets itself to the start just after reporting the score loaded, so
      // send it back once that is done, not from inside the report.
      timer = window.setTimeout(() => {
        // The user may have moved the position meanwhile (seekTick updates the target).
        const to = restoringRef.current?.tick ?? tick;
        restoringRef.current = { tick: to, sent: true, until: performance.now() + RESTORE_MS };
        api.tickPosition = to;
        if (wasPlaying) api.play();
      }, 0);
    };
    api.midiLoaded.on(restore);
    loadedRef.current = atScore;
    api.renderScore(atScore, [0]);
    return () => {
      api.midiLoaded.off(restore);
      clearTimeout(timer);
    };
  }, [atScore]);

  // Speed is relative to the score's own tempo, so tempo changes within the piece keep
  // their proportions.
  useEffect(() => {
    const speed = clampBpm(bpm) / score.tempo;
    if (apiRef.current) apiRef.current.playbackSpeed = speed;
    // The recording keeps its pitch when slowed down or sped up.
    if (audioRef.current) audioRef.current.playbackRate = Math.min(4, Math.max(0.25, speed));
    const live = liveRef.current;
    // Re-anchor the estimate so the cursor doesn't jump when the speed changes mid-play.
    // Only while the tab itself plays: just after switching from the recording, the synth
    // is still where it was paused, and the switch below sets the position.
    const api = apiRef.current;
    if (live.playing && api && !recordingMode && api.playerState === alphaTab.synth.PlayerState.Playing) {
      Object.assign(live, { tick: api.tickPosition, at: performance.now() });
    }
    // In recording mode the position is read from the audio every frame: no estimate.
    live.speed = recordingMode ? 0 : speed;
  }, [bpm, score.tempo, recordingMode]);

  // The recording's audio element, and the tick <-> time map for it.
  useEffect(() => {
    if (!media) return;
    const audio = new Audio();
    audio.preload = 'auto';
    const url = URL.createObjectURL(media.file);
    audio.src = url;
    audioRef.current = audio;
    // A second one for playing a stretch of it (playRecordingSpan), apart from the player.
    const span = new Audio();
    span.preload = 'auto';
    span.src = url;
    spanRef.current = span;
    return () => {
      audio.pause();
      span.pause();
      URL.revokeObjectURL(url);
      if (audioRef.current === audio) audioRef.current = null;
      if (spanRef.current === span) spanRef.current = null;
    };
  }, [media?.file]);
  useEffect(() => {
    syncRef.current =
      media && atScore ? { firstBar: media.firstBar, bars: media.bars, starts: startsRef.current, ends: endsRef.current } : null;
  }, [media, atScore]);

  // Playing the recording: follow its time every frame.
  const frameRef = useRef(0);
  const followRecording = useCallback(() => {
    const audio = audioRef.current;
    const sync = syncRef.current;
    const live = liveRef.current;
    if (!audio || !sync || audio.paused) {
      live.playing = false;
      setState((s) => ({ ...s, playing: false }));
      return;
    }
    let t = audio.currentTime;
    const loop = loopRef.current;
    if (loop && t >= tickToTime(sync, loop.end) - 0.01) {
      t = tickToTime(sync, loop.start);
      audio.currentTime = t;
    }
    // Skip stretches whose bars were deleted; stop after the last bar.
    const playable = playableTime(sync, t);
    if (playable === null) {
      audio.pause();
      const tick = timeToTick(sync, t);
      Object.assign(live, { tick, at: performance.now(), playing: false });
      setState((s) => ({ ...s, playing: false, tick, bar: barAtTick(startsRef.current, tick) }));
      return;
    }
    if (playable - t > 0.02) {
      t = playable;
      audio.currentTime = t;
    }
    const tick = timeToTick(sync, t);
    Object.assign(live, { tick, at: performance.now(), playing: true });
    const bar = barAtTick(startsRef.current, tick);
    const endMs = (audio.duration || 0) * 1000;
    setState((s) =>
      s.playing && s.bar === bar && Math.floor(s.timeMs / 1000) === Math.floor(t) && s.endMs === endMs
        ? s
        : { ...s, playing: true, timeMs: t * 1000, endMs, tick, bar },
    );
    frameRef.current = requestAnimationFrame(followRecording);
  }, []);
  useEffect(() => () => cancelAnimationFrame(frameRef.current), []);

  const seekTick = useCallback((tick: number) => {
    const api = apiRef.current;
    if (!api) return;
    api.tickPosition = tick;
    const r = restoringRef.current;
    if (r) restoringRef.current = { ...r, tick, until: r.sent ? performance.now() + RESTORE_MS : r.until };
    const live = liveRef.current;
    Object.assign(live, { tick, at: performance.now(), seeks: live.seeks + 1 });
    const audio = audioRef.current;
    const sync = syncRef.current;
    if (modeRef.current && audio && sync) {
      const t = tickToTime(sync, tick);
      audio.currentTime = t;
      setState((s) => ({ ...s, tick, bar: barAtTick(startsRef.current, tick), timeMs: t * 1000 }));
    } else setState((s) => ({ ...s, tick, bar: barAtTick(startsRef.current, tick) }));
  }, []);

  // Looping: `loopBars` bars from the bar under the position when it's turned on, or from
  // the bar it is moved to.
  const loopFrom = useCallback(
    (from: number) => {
      const api = apiRef.current;
      const starts = startsRef.current;
      if (!loopBars || starts[from] === undefined) return;
      const to = Math.min(starts.length - 1, from + loopBars - 1);
      const range = { start: starts[from], end: endsRef.current[to] };
      loopRef.current = range;
      if (api) {
        const r = new alphaTab.synth.PlaybackRange();
        r.startTick = range.start;
        r.endTick = range.end;
        api.playbackRange = r;
        api.isLooping = true;
      }
      setState((s) => ({ ...s, loop: { from, to } }));
      seekTick(range.start);
    },
    [loopBars, seekTick],
  );
  useEffect(() => {
    const api = apiRef.current;
    const starts = startsRef.current;
    if (!loopBars || !starts.length) {
      loopRef.current = null;
      if (api) {
        api.playbackRange = null;
        api.isLooping = false;
      }
      setState((s) => ({ ...s, loop: null }));
      return;
    }
    loopFrom(barAtTick(starts, currentTick()));
  }, [loopBars, atScore, currentTick, loopFrom]);

  /** Play the recording from the position, or from the loop's start if that is outside it. */
  const playRecording = useCallback(() => {
    const audio = audioRef.current;
    const sync = syncRef.current;
    if (!audio || !sync) return;
    const loop = loopRef.current;
    let tick = liveRef.current.tick;
    if (loop && (tick < loop.start || tick >= loop.end)) tick = loop.start;
    audio.currentTime = tickToTime(sync, tick);
    audio
      .play()
      .then(() => {
        cancelAnimationFrame(frameRef.current);
        frameRef.current = requestAnimationFrame(followRecording);
      })
      .catch((e: unknown) => setState((s) => ({ ...s, error: `The recording could not be played: ${e instanceof Error ? e.message : String(e)}` })));
  }, [followRecording]);

  // Switching what's heard while playing carries on from the same place in the other (to
  // compare the tab with the recording by ear); while paused it keeps the position.
  useEffect(() => {
    const api = apiRef.current;
    const audio = audioRef.current;
    const live = liveRef.current;
    // Where the one switched from was: the synth's own position, or the recording's own
    // time. (modeRef already says the new mode.)
    const sync = syncRef.current;
    const tick = recordingMode ? (api?.tickPosition ?? live.tick) : audio && sync ? timeToTick(sync, audio.currentTime) : live.tick;
    const carryOn = live.playing;
    cancelAnimationFrame(frameRef.current);
    api?.pause();
    audio?.pause();
    live.playing = false;
    setState((s) => ({ ...s, playing: false }));
    if (!carryOn) return;
    seekTick(tick);
    if (recordingMode) playRecording();
    else api?.play();
  }, [recordingMode, seekTick, playRecording]);

  const controls: PlayerControls = useMemo(
    () => ({
      playPause: () => {
        stopSpan();
        if (!modeRef.current) {
          apiRef.current?.playPause();
          return;
        }
        const audio = audioRef.current;
        if (audio && !audio.paused) audio.pause();
        else playRecording();
      },
      toStart: () => seekTick(0),
      toEnd: () => {
        const starts = startsRef.current;
        seekTick(starts[starts.length - 1] ?? 0);
      },
      prevBar: () => {
        const api = apiRef.current;
        const starts = startsRef.current;
        if (!api || !starts.length) return;
        const now = currentTick();
        const bar = barAtTick(starts, now);
        // Ticks run at the score's tempo; convert the grace period using the current speed.
        const ticksPerMs = (960 * (score.tempo * api.playbackSpeed)) / 60000;
        const intoBar = now - starts[bar];
        seekTick(starts[intoBar > BACK_GRACE_MS * ticksPerMs ? bar : Math.max(0, bar - 1)]);
      },
      nextBar: () => {
        const api = apiRef.current;
        const starts = startsRef.current;
        if (!api || !starts.length) return;
        const bar = barAtTick(starts, currentTick());
        seekTick(starts[Math.min(starts.length - 1, bar + 1)]);
      },
      seekBar: (index: number) => seekTick(startsRef.current[index] ?? 0),
      seekTick,
      playLoopFrom: (bar: number) => {
        loopFrom(bar);
        if (!modeRef.current) apiRef.current?.play(); // does nothing if already playing
        else if (audioRef.current?.paused) playRecording();
      },
      playBeat: (bar: number, beat: number) => {
        stopSpan();
        const b = atScore?.tracks[0]?.staves[0]?.bars[bar]?.voices[0]?.beats[beat];
        if (b && apiRef.current) apiRef.current.playBeat(b);
      },
      recordingTime: (tick: number) => {
        const sync = syncRef.current;
        if (!sync) return null;
        const last = Math.min(sync.starts.length, sync.firstBar + sync.bars.length) - 1;
        return tick < sync.starts[sync.firstBar] || tick >= sync.ends[last] ? null : tickToTime(sync, tick);
      },
      playRecordingSpan: (from: number, to: number) => {
        const span = spanRef.current;
        if (!span) return;
        stopSpan();
        cancelAnimationFrame(frameRef.current);
        apiRef.current?.pause();
        audioRef.current?.pause();
        liveRef.current.playing = false;
        setState((s) => ({ ...s, playing: false }));
        span.playbackRate = audioRef.current?.playbackRate ?? 1;
        span.currentTime = from;
        const watch = () => {
          if (span.paused) return;
          if (span.currentTime >= to) span.pause();
          else spanFrame.current = requestAnimationFrame(watch);
        };
        span
          .play()
          .then(watch)
          .catch((e: unknown) => setState((s) => ({ ...s, error: `The recording could not be played: ${e instanceof Error ? e.message : String(e)}` })));
      },
    }),
    [seekTick, loopFrom, score.tempo, atScore, currentTick, playRecording, stopSpan],
  );

  return { state, controls, live: liveRef };
}
