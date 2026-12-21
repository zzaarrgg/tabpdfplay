import { useEffect, useState, type ReactNode } from 'react';
import { DURATIONS, type Bar, type Beat, type Duration, type ParsedSystem } from '@tabpdfplay/shared';
import {
  BENDS,
  bendKey,
  deleteBeat,
  insertBeatAfter,
  setFret,
  setRest,
  setRhythm,
  SLIDES,
  updateBar,
  updateBeat,
  updateNote,
} from '../editor/edits';
import type { ScoreBar } from '../model/score';

export interface Selection {
  /** Document-wide bar index. */
  bar: number;
  /** Beat within the bar, or null when the bar has no beats. */
  beat: number | null;
  /** With shift-click: the other end of a range of bars selected. */
  to?: number;
}

interface Props {
  scoreBar: ScoreBar;
  /** Bar index within its line, for applying edits to the line's ParsedSystem. */
  localBar: number;
  bar: Bar;
  beatIndex: number | null;
  label: string;
  /** Open-string note names, string 1 (top line) first, e.g. e B G D A E. */
  stringNames: string[];
  canRevert: boolean;
  /** Apply an edit to this bar's line; optionally move the selection to another beat. */
  onEdit(fn: (sys: ParsedSystem) => ParsedSystem, selectBeat?: number | null): void;
  onRevert(): void;
  /** Joining notes heard twice (editor/joinRepeats.ts). */
  canJoin(string: number): boolean;
  /** A tied note's tie holds: the note before on its string is the same fret. */
  tieHolds(string: number): boolean;
  onJoin(string: number): void;
  /** Pitches struck in this bar, for joining one pitch's repeats over several bars. */
  pitches: { midi: number; name: string }[];
  onJoinRepeats(pitch: number | null, bars: number | 'end'): { joined: number; blocked: number };
  onStep(dir: -1 | 1): void;
  onHear(): void;
  onClose(): void;
  /** Tools for the whole bar, shown at the end. */
  barTools?: ReactNode;
}

const DURATION_NAMES: Record<Duration, string> = {
  1: 'whole', 2: 'half', 4: 'quarter', 8: 'eighth', 16: '16th', 32: '32nd', 64: '64th',
};
const TUPLETS: { key: string; label: string; value: Beat['tuplet'] }[] = [
  { key: '', label: '—', value: null },
  { key: '3:2', label: 'triplet', value: { n: 3, inSpaceOf: 2 } },
  { key: '5:4', label: '5 in 4', value: { n: 5, inSpaceOf: 4 } },
  { key: '6:4', label: '6 in 4', value: { n: 6, inSpaceOf: 4 } },
  { key: '7:4', label: '7 in 4', value: { n: 7, inSpaceOf: 4 } },
];

export function BeatEditor(p: Props) {
  const { bar, beatIndex, localBar } = p;
  const beat = beatIndex === null ? null : bar.beats[beatIndex];
  const editBeat = (fn: (b: Beat) => Beat) => {
    if (beatIndex !== null) p.onEdit((sys) => updateBeat(sys, localBar, beatIndex, fn));
  };

  return (
    <aside className="editor" aria-label="Note editor">
      <header className="editor-head">
        <strong>
          Bar {p.label}
          {beat ? ` · beat ${beatIndex! + 1} of ${bar.beats.length}` : ''}
        </strong>
        <span className="spacer" />
        <button className="mini" title="Previous beat" onClick={() => p.onStep(-1)}>◀</button>
        <button className="mini" title="Next beat" onClick={() => p.onStep(1)}>▶</button>
        <button className="mini" title="Close editor" onClick={p.onClose}>✕</button>
      </header>

      {p.scoreBar.problem && <p className="editor-problem">⚠ {p.scoreBar.problem}</p>}

      <BarFields bar={bar} effective={p.scoreBar.timeSignature} onEdit={(fn) => p.onEdit((sys) => updateBar(sys, localBar, fn))} />

      {!beat ? (
        <div className="editor-empty">
          <p>No notes have been read in this bar.</p>
          <button
            className="button"
            onClick={() => {
              p.onEdit((sys) => insertBeatAfter(sys, localBar, null).system, 0);
            }}
          >
            Add a beat
          </button>
        </div>
      ) : (
        <>
          <fieldset className="editor-group">
            <legend>Beat</legend>
            <div className="editor-row">
              <label>
                Length
                <select
                  value={beat.duration}
                  onChange={(e) => editBeat((b) => setRhythm(b, { duration: Number(e.target.value) as Duration }))}
                >
                  {DURATIONS.map((d) => (
                    <option key={d} value={d}>{DURATION_NAMES[d]}</option>
                  ))}
                </select>
              </label>
              <label>
                Dots
                <select value={beat.dots} onChange={(e) => editBeat((b) => setRhythm(b, { dots: Number(e.target.value) }))}>
                  <option value={0}>—</option>
                  <option value={1}>•</option>
                  <option value={2}>••</option>
                </select>
              </label>
              <label>
                Tuplet
                <select
                  value={beat.tuplet ? `${beat.tuplet.n}:${beat.tuplet.inSpaceOf}` : ''}
                  onChange={(e) => editBeat((b) => setRhythm(b, { tuplet: TUPLETS.find((t) => t.key === e.target.value)?.value ?? null }))}
                >
                  {TUPLETS.map((t) => (
                    <option key={t.key} value={t.key}>{t.label}</option>
                  ))}
                </select>
              </label>
            </div>
            <div className="editor-row checks">
              <label><input type="checkbox" checked={beat.rest} onChange={(e) => editBeat((b) => setRest(b, e.target.checked))} /> Rest</label>
              <label title="A quick note just before the next beat. It takes no time in the bar."><input type="checkbox" disabled={beat.rest} checked={!!beat.grace} onChange={(e) => editBeat((b) => ({ ...b, grace: e.target.checked }))} /> Grace</label>
              <label><input type="checkbox" checked={beat.palmMute} onChange={(e) => editBeat((b) => ({ ...b, palmMute: e.target.checked }))} /> P.M.</label>
              <label><input type="checkbox" checked={beat.letRing} onChange={(e) => editBeat((b) => ({ ...b, letRing: e.target.checked }))} /> Let ring</label>
            </div>
          </fieldset>

          <fieldset className="editor-group">
            <legend>Notes</legend>
            <table className="strings">
              <thead>
                <tr><th /><th>Fret</th><th title="Tied from the note before on this string (same fret): it rings on instead of being played again">Tie</th><th title="Hammer-on / pull-off to the next note">H/P</th><th>Slide</th><th>Bend</th><th /></tr>
              </thead>
              <tbody>
                {p.stringNames.map((name, i) => {
                  const s = i + 1;
                  const note = beat.notes.find((n) => n.string === s);
                  return (
                    <tr key={s}>
                      <th scope="row">{name}</th>
                      <td>
                        <input
                          className="fret-input"
                          aria-label={`Fret on ${name} string`}
                          value={note ? (note.dead ? 'x' : String(note.fret)) : ''}
                          placeholder="·"
                          onChange={(e) => editBeat((b) => setFret(b, s, e.target.value))}
                        />
                      </td>
                      <td className={note?.tie && !p.tieHolds(s) ? 'tie-broken' : undefined}>
                        <input type="checkbox" aria-label="Tie" disabled={!note} checked={!!note?.tie} onChange={(e) => editBeat((b) => updateNote(b, s, { tie: e.target.checked }))} />
                        {note?.tie && !p.tieHolds(s) && (
                          <span title="Nothing to tie to: the note before on this string is a different fret (or there is none), so this note is played. To let it ring on, leave Tie off here, and tie the same fret in the beats after.">⚠</span>
                        )}
                      </td>
                      <td><input type="checkbox" aria-label="Hammer-on or pull-off" disabled={!note} checked={!!note?.legato} onChange={(e) => editBeat((b) => updateNote(b, s, { legato: e.target.checked }))} /></td>
                      <td>
                        <select aria-label="Slide" disabled={!note} value={note?.slide ?? 'none'} onChange={(e) => editBeat((b) => updateNote(b, s, { slide: e.target.value as (typeof SLIDES)[number]['value'] }))}>
                          {SLIDES.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                        </select>
                      </td>
                      <td>
                        <select aria-label="Bend" disabled={!note} value={bendKey(note?.bend ?? null)} onChange={(e) => editBeat((b) => updateNote(b, s, { bend: BENDS.find((o) => o.key === e.target.value)?.bend ?? null }))}>
                          {BENDS.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
                        </select>
                      </td>
                      <td>
                        {note && p.canJoin(s) && (
                          <button
                            className="mini"
                            title="Join to the same note in the beat before: it was heard twice but rang on (moves it to that note's string and ties it)"
                            onClick={() => p.onJoin(s)}
                          >
                            Join
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </fieldset>

          <JoinRepeats pitches={p.pitches} onJoin={p.onJoinRepeats} />

          <div className="editor-actions">
            <button className="button" onClick={p.onHear} title="Play just this beat">♪ Hear beat</button>
            <button
              className="button"
              onClick={() => p.onEdit((sys) => insertBeatAfter(sys, localBar, beatIndex).system, beatIndex! + 1)}
            >
              + Beat after
            </button>
            <button
              className="button"
              onClick={() =>
                p.onEdit(
                  (sys) => deleteBeat(sys, localBar, beatIndex!),
                  bar.beats.length > 1 ? Math.min(beatIndex!, bar.beats.length - 2) : null,
                )
              }
            >
              Delete beat
            </button>
          </div>
        </>
      )}

      {p.canRevert && (
        <button className="link" onClick={p.onRevert}>
          Undo all edits to this bar
        </button>
      )}

      {p.barTools}
    </aside>
  );
}

/** Join every repeat of a pitch (or any pitch) over a range of bars from this one. */
function JoinRepeats({ pitches, onJoin }: { pitches: Props['pitches']; onJoin: Props['onJoinRepeats'] }) {
  const [pitch, setPitch] = useState<string>('any');
  const [bars, setBars] = useState<string>('1');
  const [result, setResult] = useState<string | null>(null);
  useEffect(() => setResult(null), [pitch, bars]);
  const run = () => {
    const r = onJoin(pitch === 'any' ? null : Number(pitch), bars === 'end' ? 'end' : Number(bars));
    const parts = [r.joined ? `Joined ${r.joined} note${r.joined === 1 ? '' : 's'}.` : 'Nothing to join.'];
    if (r.blocked) parts.push(`${r.blocked} couldn't move to the string of the note before, as it's in use.`);
    setResult(parts.join(' '));
  };
  return (
    <fieldset className="editor-group">
      <legend title="Notes heard twice because another string was struck while they rang">Repeated notes</legend>
      <div className="editor-row">
        <label>
          Pitch
          <select value={pitch} onChange={(e) => setPitch(e.target.value)}>
            <option value="any">Any</option>
            {pitches.map((x) => (
              <option key={x.midi} value={x.midi}>{x.name}</option>
            ))}
          </select>
        </label>
        <label>
          Bars
          <select value={bars} onChange={(e) => setBars(e.target.value)}>
            <option value="1">This bar</option>
            <option value="2">2 from here</option>
            <option value="4">4 from here</option>
            <option value="8">8 from here</option>
            <option value="end">To the end</option>
          </select>
        </label>
        <button
          className="button"
          onClick={run}
          title="Tie each note that repeats the same pitch from the beat straight before, so it rings on instead of being struck again"
        >
          Join
        </button>
      </div>
      {result && <p className="muted">{result}</p>}
    </fieldset>
  );
}

/** Time signature and tempo for the bar. */
function BarFields({ bar, effective, onEdit }: { bar: Bar; effective: [number, number]; onEdit(fn: (b: Bar) => Bar): void }) {
  const [ts, setTs] = useState(bar.timeSignature?.join('/') ?? '');
  const [tempo, setTempo] = useState(bar.tempo ? String(bar.tempo) : '');
  useEffect(() => setTs(bar.timeSignature?.join('/') ?? ''), [bar.timeSignature]);
  useEffect(() => setTempo(bar.tempo ? String(bar.tempo) : ''), [bar.tempo]);

  const commitTs = () => {
    const m = /^\s*(\d{1,2})\s*\/\s*(1|2|4|8|16|32)\s*$/.exec(ts);
    if (ts.trim() === '') onEdit((b) => ({ ...b, timeSignature: null }));
    else if (m) onEdit((b) => ({ ...b, timeSignature: [Number(m[1]), Number(m[2])] }));
    else setTs(bar.timeSignature?.join('/') ?? '');
  };
  const commitTempo = () => {
    const n = Number(tempo);
    if (tempo.trim() === '') onEdit((b) => ({ ...b, tempo: null }));
    else if (Number.isFinite(n) && n >= 20 && n <= 400) onEdit((b) => ({ ...b, tempo: Math.round(n) }));
    else setTempo(bar.tempo ? String(bar.tempo) : '');
  };

  return (
    <fieldset className="editor-group">
      <legend>Bar</legend>
      <div className="editor-row">
        <label>
          Time
          <input
            className="short"
            value={ts}
            placeholder={effective.join('/')}
            onChange={(e) => setTs(e.target.value)}
            onBlur={commitTs}
            onKeyDown={(e) => e.key === 'Enter' && commitTs()}
            title="Time signature starting at this bar (empty = carry on from earlier bars)"
          />
        </label>
        <label>
          Tempo
          <input
            className="short"
            value={tempo}
            placeholder="—"
            onChange={(e) => setTempo(e.target.value.replace(/[^\d]/g, ''))}
            onBlur={commitTempo}
            onKeyDown={(e) => e.key === 'Enter' && commitTempo()}
            title="Tempo change starting at this bar, in BPM (empty = none)"
          />
        </label>
      </div>
    </fieldset>
  );
}
