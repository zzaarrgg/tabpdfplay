import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PageView } from './components/PageView';
import { Transport } from './components/Transport';
import { BeatEditor, type Selection } from './components/BeatEditor';
import { BarTools } from './components/BarTools';
import { nearestBeat } from './editor/edits';
import { DEFAULT_PROGRAM, noteShading, type NoteShading } from './playback/toAlphaTab';
import { usePlayer, type Hear, type RecordingMedia } from './playback/usePlayer';
import { liveTick, useCursor } from './playback/useCursor';
import { barStartNear, buildTimeline, cursorAt, tickAtClick } from './playback/timeline';
import { useTabDocument } from './state/useTabDocument';
import { download, fileNameFor, isProjectFileName, projectNameOf, saveProjectFile, type SaveHandle } from './state/project';
import { ExportDialog, type ExportFormat, type ExportOptions } from './components/ExportDialog';
import { sectionImage } from './export/image';
import { sectionPdf } from './export/pdf';
import { sliceScore } from './export/section';
import { toGuitarPro } from './export/guitarPro';
import { toMusicXml } from './export/musicXml';
import { toMidi } from './export/midi';
import { TuningDialog } from './components/TuningDialog';
import { describeTuning, noteName, pitchClass, presetName } from './model/tuning';
import { canJoin, joinRepeats, pitchesInBar, tieHolds, type JoinScope } from './editor/joinRepeats';
import { TrackDialog, type TrackRequest } from './components/TrackDialog';
import { SCORE_EXTENSIONS } from './ingest/scoreFile';
import { MEDIA_EXTENSIONS } from './ingest/mediaFile';
import { TIME_SIGNATURES, type Detector } from '@tabpdfplay/shared';
import { AboutDialog } from './components/AboutDialog';

export default function App() {
  // Guitar Pro / MusicXML files with several tracks ask which one to use.
  const [trackRequest, setTrackRequest] = useState<TrackRequest | null>(null);
  const chooseTrack = useCallback(
    (fileName: string, tracks: TrackRequest['tracks']) =>
      new Promise<number | null>((resolve) =>
        setTrackRequest({
          fileName,
          tracks,
          resolve: (track) => {
            setTrackRequest(null);
            resolve(track);
          },
        }),
      ),
    [],
  );
  const doc = useTabDocument({ chooseTrack });
  const { pages, systems, parse, score } = doc;
  /** The first recording added, if any: its time signature is shown and set in the toolbar. */
  const recording = doc.sources.find((src) => src.transcription);
  const detector: Detector = recording?.transcription?.detection.detector ?? 'basic-pitch';
  const [showLayout, setShowLayout] = useState(false);
  const [showNotes, setShowNotes] = useState(true);
  const [shading, setShading] = useState<NoteShading>(() => ({ ...noteShading }));
  const [playVelocity, setPlayVelocity] = useState(false);
  const shade = (change: Partial<NoteShading>) => {
    setShading((was) => ({ ...was, ...change }));
    doc.setNoteShading(change);
  };
  const [editMode, setEditMode] = useState(false);
  const [selection, setSelection] = useState<Selection | null>(null);

  // Playback. BPM follows the tempo read from the image until the user changes it.
  const [program, setProgram] = useState(DEFAULT_PROGRAM);
  const [bpm, setBpm] = useState(score.tempo);
  useEffect(() => setBpm(score.tempo), [score.tempo]);
  // Playing a recording in step with its tab.
  const [hear, setHear] = useState<Hear>('tab');
  const [loopBars, setLoopBars] = useState(0);
  const media = useMemo((): RecordingMedia | undefined => {
    if (!recording?.timing) return undefined;
    const own = systems.filter((s) => s.page >= recording.firstPage && s.page < recording.firstPage + recording.pageCount);
    if (!own.length) return undefined;
    return { file: recording.file, firstBar: Math.min(...own.map((s) => s.firstBar)), bars: recording.timing.bars };
  }, [recording, systems]);
  const player = usePlayer(score, bpm, program, { media, hear: media ? hear : 'tab', loopBars, velocity: playVelocity });
  const barLabels = useMemo(() => {
    let last = 0;
    return score.bars.map((b) => String((last = b.bar?.number ?? last + 1)));
  }, [score]);

  // The open project: files can be added once there is one (new or opened). Its name is
  // the file it was opened from or last saved as; `handle` is where (Chrome and Edge).
  const [project, setProject] = useState<{ name: string; handle?: SaveHandle } | null>(null);

  /** Add files to the project, or open a saved project (which replaces everything). */
  const open = async (files: FileList | File[] | null | undefined) => {
    const list = Array.from(files ?? []);
    if (!list.length) return;
    const projectFile = list.length === 1 && isProjectFileName(list[0].name) ? list[0] : undefined;
    if (!project && !projectFile) return; // nothing to add files to yet
    const saved = await doc.open(list);
    if (saved) {
      setSelection(null);
      if (projectFile) setProject({ name: projectNameOf(projectFile.name) });
    }
    if (saved?.program) setProgram(saved.program);
    if (saved?.bpm) setTimeout(() => setBpm(saved.bpm!), 0); // after the score's own tempo applies
  };
  const startNew = () => {
    if (doc.sources.length && !window.confirm('Start a new project? Unsaved notes and edits will be lost.')) return;
    setSelection(null);
    setEditMode(false);
    setProgram(DEFAULT_PROGRAM);
    doc.clear();
    setProject({ name: 'Untitled' });
  };

  // Open-string names for the editor: lower-case for the top string, as tab usually shows.
  const stringNames = useMemo(
    () => doc.tuning.map((n, i) => (i === 0 ? pitchClass(n).toLowerCase() : pitchClass(n))),
    [doc.tuning],
  );
  const [tuningOpen, setTuningOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);

  // Cursor on the image, click-to-seek, and keeping the playing line in view.
  const scrollerRef = useRef<HTMLElement>(null);
  const timeline = useMemo(() => buildTimeline(score), [score]);
  const registerCursor = useCursor(timeline, player.live, systems, scrollerRef);
  const { seekTick, playLoopFrom } = player.controls;
  const loopStart = player.state.loop?.from;

  // Tapping the first beat of bars. While playing, taps wait (shown on the tab) until it
  // stops, as redrawing moves the music on the page and would interrupt the sound.
  const [taps, setTaps] = useState<{ tick: number; time: number }[][]>([]);
  const tapsRef = useRef(taps);
  tapsRef.current = taps;
  const { recordingTime } = player.controls;
  const { tapBars, startBar, heardTime, untapBar } = doc;
  /** Why B did nothing, if so. */
  const [tapProblem, setTapProblem] = useState<string | null>(null);
  useEffect(() => setTapProblem(null), [timeline, player.state.tick, player.state.playing]);
  const recordingFile = media?.file;
  /** `player.live.seeks` when the cursor was put on the selected beat; null once played on. */
  const cursorOnSelection = useRef<number | null>(null);
  const onTap = useCallback(() => {
    if (!recordingFile) return;
    const tick = liveTick(timeline, player.live.current);
    if (!player.live.current.playing) {
      // Paused: exactly on the note under the cursor, or if that bar start is the user's
      // already, take it away.
      // The beat selected in the editor, unless the cursor has been moved since. It can be
      // past the end of an over-full bar, where the cursor can't go.
      const beat = editMode && selection?.to === undefined && cursorOnSelection.current === player.live.current.seeks ? selection?.beat : null;
      const bar = beat != null ? timeline.bars[selection!.bar] : undefined;
      const beatTick = bar?.beats[beat!]?.tick;
      const at = bar && beatTick === undefined ? { tick: bar.end, bar, beat: beat!, allowed: true } : barStartNear(timeline, beatTick ?? tick);
      const exact = at && (heardTime(recordingFile, score.bars[at.bar.index]?.id, at.beat) ?? recordingTime(at.tick));
      if (!at || exact === null) return; // in another file's bars
      if (!at.allowed) return setTapProblem("A bar can't start inside a triplet");
      setSelection(null); // bars are about to be renumbered
      if (at.tick === at.bar.start && score.bars[at.bar.index]?.tapped) untapBar(recordingFile, exact);
      else startBar(recordingFile, exact);
      return;
    }
    const time = recordingTime(tick);
    if (time === null) return; // in another file's bars
    setTaps((runs) => {
      const run = runs[runs.length - 1];
      const last = run?.[run.length - 1];
      const tap = { tick, time };
      // Going back (a loop, or a click) starts a new run.
      return last && time > last.time ? [...runs.slice(0, -1), [...run, tap]] : [...runs, [tap]];
    });
  }, [recordingFile, timeline, player.live, recordingTime, heardTime, score, startBar, untapBar, editMode, selection]);
  useEffect(() => setTaps([]), [recordingFile]);
  const playing = player.state.playing;
  useEffect(() => {
    if (playing) cursorOnSelection.current = null;
  }, [playing]);
  useEffect(() => {
    if (playing || !recordingFile || !tapsRef.current.length) return;
    setSelection(null);
    tapBars(recordingFile, tapsRef.current.map((run) => run.map((t) => t.time)));
    setTaps([]);
  }, [playing, recordingFile, tapBars]);
  const tapMarks = useMemo(
    () =>
      taps.flat().flatMap(({ tick }) => {
        const at = cursorAt(timeline, tick);
        return at ? [{ page: at.bar.page, system: at.bar.system, x: at.x }] : [];
      }),
    [taps, timeline],
  );

  // In edit mode a click selects the nearest beat (Shift-click: a range of bars from the
  // one selected); otherwise it seeks there.
  const onBarClick = useCallback(
    (index: number, x: number, shift: boolean) => {
      // While looping, clicking another bar plays the loop from there; in the loop's first bar it
      // goes to the note clicked, as without a loop.
      if (!editMode && loopStart !== undefined && index !== loopStart) playLoopFrom(index);
      else if (!editMode) seekTick(tickAtClick(timeline, index, x));
      else if (shift) setSelection((cur) => (cur ? { ...cur, to: index } : { bar: index, beat: null }));
      else setSelection({ bar: index, beat: nearestBeat(score.bars[index]?.bar ?? null, x) });
    },
    [editMode, score, seekTick, playLoopFrom, loopStart, timeline],
  );
  // In edit mode the play cursor follows the beat being edited (clicked, or stepped to with
  // ◀ ▶), so play starts from there. While playing it is left alone, so the music carries on.
  const timelineRef = useRef(timeline);
  timelineRef.current = timeline;
  const selBar = editMode ? selection?.bar : undefined;
  const selBeat = editMode ? selection?.beat : undefined;
  useEffect(() => {
    if (selBar === undefined || player.live.current.playing) return;
    const bar = timelineRef.current.bars[selBar];
    if (bar) seekTick(selBeat != null ? (bar.beats[selBeat]?.tick ?? bar.start) : bar.start);
    cursorOnSelection.current = player.live.current.seeks;
  }, [selBar, selBeat, seekTick, player.live]);

  /** Several bars selected: first and last index. */
  const range = useMemo((): [number, number] | undefined => {
    if (!editMode || !selection || selection.to === undefined || selection.to === selection.bar) return undefined;
    return [Math.min(selection.bar, selection.to), Math.max(selection.bar, selection.to)];
  }, [editMode, selection]);
  const clickable = editMode ? timeline.bars.length > 0 : player.state.ready && timeline.bars.length > 0;

  // Per-page slices, memoised so pages only re-render when their own content changes.
  const perPage = useMemo(
    () =>
      pages.map((p) => ({
        systems: systems.filter((s) => s.page === p.index),
        bars: score.bars.filter((b) => b.page === p.index),
      })),
    [pages, systems, score],
  );
  const tapsByPage = useMemo(
    () => new Map([...new Set(tapMarks.map((t) => t.page))].map((page) => [page, tapMarks.filter((t) => t.page === page)])),
    [tapMarks],
  );

  // The bar being edited, located within its line.
  const sel = useMemo(() => {
    if (!editMode || !selection) return null;
    const scoreBar = score.bars[selection.bar];
    const system = scoreBar && systems[scoreBar.system];
    if (!system) return null;
    const localBar = selection.bar - system.firstBar;
    const sysData = doc.editedSystem(system.index);
    const bar = sysData.bars[localBar];
    if (!bar) return null;
    const beat = selection.beat !== null && selection.beat < bar.beats.length ? selection.beat : bar.beats.length ? 0 : null;
    return {
      scoreBar,
      system,
      localBar,
      bar,
      beat,
      canRevert: !!scoreBar.id && !!doc.edits[scoreBar.id],
    };
  }, [editMode, selection, score, systems, doc]);

  // Joining notes heard twice: the document's lines as edited, in order.
  const lines = useMemo(() => systems.map((s) => doc.editedSystem(s.index)), [systems, doc]);
  const joinTools = useMemo(() => {
    if (!sel) return null;
    const line = systems.indexOf(sel.system);
    const here: [number, number] = [line, sel.localBar];
    const apply = (scope: JoinScope) => {
      const r = joinRepeats(lines, doc.tuning, scope);
      doc.editLines([...r.changed].map((li) => [systems[li].index, () => r.lines[li]]));
      return r;
    };
    const placeOf = (barIndex: number): [number, number] => {
      const b = score.bars[Math.min(score.bars.length - 1, barIndex)];
      const sys = systems[b.system];
      return [systems.indexOf(sys), b.index - sys.firstBar];
    };
    const at = sel.beat === null ? null : { line, bar: sel.localBar, beat: sel.beat };
    return {
      canJoin: (string: number) => !!at && canJoin(lines, doc.tuning, at, string),
      tieHolds: (string: number) => !!at && tieHolds(lines, at, string),
      onJoin: (string: number) => {
        if (at) apply({ from: here, to: here, pitch: null, only: { ...at, string } });
      },
      pitches: pitchesInBar(lines[line], sel.localBar, doc.tuning).map((midi) => ({ midi, name: noteName(midi) })),
      onJoinRepeats: (pitch: number | null, bars: number | 'end') => {
        const to = placeOf(bars === 'end' ? score.bars.length - 1 : selection!.bar + bars - 1);
        return apply({ from: here, to, pitch });
      },
    };
  }, [sel, systems, lines, doc, score, selection]);

  // Deleting bars, section titles and page breaks (recordings only).
  const [barError, setBarError] = useState<string | null>(null);
  useEffect(() => setBarError(null), [selection]);
  const barTools = (() => {
    if (!editMode || !selection) return null;
    const [lo, hi] = range ?? [selection.bar, selection.bar];
    const first = doc.barSource(lo);
    const last = doc.barSource(hi);
    const drawn = (at: typeof first) => !!at && (!!at.source.transcription || at.source.track !== undefined);
    const label = lo === hi ? (barLabels[lo] ?? String(lo + 1)) : `${barLabels[lo] ?? lo + 1}–${barLabels[hi] ?? hi + 1}`;
    const unavailable = !drawn(first) || !drawn(last)
      ? "Bars of images and PDFs can't be deleted, given a section title or start a page yet."
      : first!.source !== last!.source
        ? 'Select bars of one file at a time.'
        : undefined;
    return (
      <>
        <BarTools
          label={label}
          count={hi - lo + 1}
          unavailable={unavailable}
          section={score.bars[lo]?.section}
          pageBreak={score.bars[lo]?.pageBreak}
          canPageBreak={!!first && first.index > 0}
          onDelete={() => {
            const why = doc.deleteBars(lo, hi);
            if (why) setBarError(why);
            else setSelection(null);
          }}
          onSection={(title) => doc.setSection(lo, title)}
          onPageBreak={(on) => doc.setPageBreak(lo, on)}
        />
        {barError && <p className="error">{barError}</p>}
      </>
    );
  })();
  const hasCuts = doc.sources.some((src) => src.transcription?.cuts?.length || src.barChanges?.deleted?.length);

  const stepBeat = (dir: -1 | 1) => {
    if (!sel) return;
    const next = sel.beat === null ? null : sel.beat + dir;
    if (next !== null && next >= 0 && next < sel.bar.beats.length) return setSelection({ bar: selection!.bar, beat: next });
    const barIndex = selection!.bar + dir;
    const target = score.bars[barIndex];
    if (!target) return;
    const count = target.bar?.beats.length ?? 0;
    setSelection({ bar: barIndex, beat: count ? (dir > 0 ? 0 : count - 1) : null });
  };

  useEffect(() => {
    if (!editMode) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setSelection(null);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editMode]);

  // Export and project saving.
  const [exportOpen, setExportOpen] = useState(false);
  const firstFile = (doc.sources[0]?.file.name ?? 'tab').replace(/\.tabplay\.json$|\.[^.]+$/i, '');
  const baseName = project && project.name !== 'Untitled' ? project.name : firstFile;
  const runExport = async (format: ExportFormat, from: number, to: number, title: string, opts: ExportOptions) => {
    const name = fileNameFor(title, baseName);
    if (format === 'png') {
      download(await sectionImage(pages, systems, from, to, title), `${name}.png`, 'image/png');
      return;
    }
    if (format === 'pdf') {
      // New pages only where the A4 page is full, and at the user's page breaks if asked.
      const marks = opts.pageBreaks ? score.bars.map((b) => ({ pageBreak: b.pageBreak })) : [];
      download(await sectionPdf(pages, systems, marks, from, to, title), `${name}.pdf`, 'application/pdf');
      return;
    }
    const part = sliceScore(score, from, to);
    if (format === 'gp') download(toGuitarPro(part, { title, program }), `${name}.gp`, 'application/octet-stream');
    else if (format === 'midi') download(toMidi(part, { title, program }), `${name}.mid`, 'audio/midi');
    else {
      const notation = format === 'sheet';
      download(toMusicXml(part, { title, program, notation }), `${name}.musicxml`, 'application/vnd.recordare.musicxml+xml');
    }
  };
  const saveProject = async () => {
    try {
      const saved = await saveProjectFile(() => doc.saveProject({ bpm, program }), baseName, project?.handle);
      if (saved) setProject({ name: projectNameOf(saved.name), handle: saved.handle ?? project?.handle });
    } catch (e) {
      window.alert(`The project wasn't saved: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  // Edits to a recording or score file redraw it, which can move the bar being edited.
  useEffect(() => {
    const el = editMode ? scrollerRef.current?.querySelector('.selected-beat') : null;
    const view = scrollerRef.current?.getBoundingClientRect();
    const at = el?.getBoundingClientRect();
    if (el && view && at && (at.bottom < view.top || at.top > view.bottom)) el.scrollIntoView({ block: 'center' });
  }, [systems]);

  const barCount = systems.reduce((n, s) => n + s.bars.length, 0);
  const done = parse.filter((p) => p.status === 'done').length;
  const unread = parse.length - done;
  const failed = parse.flatMap((p, i) => (p.status === 'error' ? [`Line ${i + 1}: ${p.error}`] : []));
  const parsing = parse.some((p) => p.status === 'parsing');
  const toCheck = score.bars.filter((b) => b.problem).length;
  const lowBars = score.bars.filter((b) => b.review === 'low').map((b) => b.index);
  const checkingCount = score.bars.filter((b) => b.review === 'checking').length;
  const editedLines = doc.editedBars;

  return (
    <div className="app">
      <header className="toolbar">
        <h1>TabPdfPlay</h1>
        <button className="button" onClick={startNew} title="Start an empty project (keeps the tuning)">
          New project
        </button>
        <label className="button" title="Open a saved .tabplay.json project (replaces what is open)">
          Open project…
          <input
            type="file"
            accept=".json,application/json"
            hidden
            onChange={(e) => {
              open(e.target.files);
              e.target.value = '';
            }}
          />
        </label>
        {project && (
          <>
            <button
              className="button"
              onClick={saveProject}
              disabled={!doc.sources.length}
              title="Choose a folder and name, and save the files, the notes read and your edits, to reopen later"
            >
              Save project…
            </button>
            <button
              className="button"
              onClick={() => setExportOpen(true)}
              disabled={!pages.length}
              title="Save bars as an image, Guitar Pro, MusicXML (tab or sheet music) or MIDI"
            >
              Export…
            </button>
            <label className="button" title="Add images or PDFs of tab, Guitar Pro / MusicXML files, or audio / video recordings of guitar; their bars follow on after the ones already here">
              Add file…
              <input
                type="file"
                accept={['image/png', 'image/jpeg', 'application/pdf', ...SCORE_EXTENSIONS, 'audio/*', 'video/*', ...MEDIA_EXTENSIONS].join(',')}
                multiple
                hidden
                onChange={(e) => {
                  open(e.target.files);
                  e.target.value = '';
                }}
              />
            </label>
            <span className="filename" title={doc.sources.map((s) => s.file.name).join('\n')}>
              {project.name}
              {doc.sources.length > 0 && ` · ${doc.sources.length} file${doc.sources.length === 1 ? '' : 's'}`}
              {systems.length > 0 && ` · ${systems.length} lines · ${barCount} bars`}
            </span>
          </>
        )}
        {!parsing && (done > 0 || editedLines > 0) && (
          <span className={toCheck ? 'warn' : 'ok'}>
            {toCheck ? `${toCheck} bar${toCheck === 1 ? '' : 's'} to check` : 'All bars add up'}
          </span>
        )}
        {lowBars.length > 0 && (
          <select
            className="review-select"
            value=""
            title="Bars the reader was unsure of are outlined in amber"
            onChange={(e) => {
              if (e.target.value === 'check') void doc.checkBars(lowBars);
              else if (e.target.value === 'accept') doc.acceptBars(lowBars);
            }}
          >
            <option value="" disabled>
              {lowBars.length} low-confidence bar{lowBars.length === 1 ? '' : 's'}…
            </option>
            <option value="check">Send all to Claude to check</option>
            <option value="accept">Accept all as read</option>
          </select>
        )}
        {checkingCount > 0 && <span>Claude is checking {checkingCount} bar{checkingCount === 1 ? '' : 's'}…</span>}
        {failed.length > 0 && (
          <span className="error" title={failed.join('\n')}>
            {failed.length} line{failed.length === 1 ? '' : 's'} failed
          </span>
        )}
        {doc.loading && <span>{doc.progress ?? 'Loading…'}</span>}
        {doc.error && <span className="error">{doc.error}</span>}
        {doc.notice && (
          <span className="warn notice" title={doc.notice}>
            {doc.notice}
          </span>
        )}
        <span className="spacer" />
        {systems.length > 0 && (
          <button
            className="button primary"
            onClick={() => doc.readNotes(unread === 0)}
            disabled={parsing}
            title={unread === 0 ? 'Read every line again (unchanged lines come from the cache)' : 'Read the lines not read yet'}
          >
            {parsing
              ? `Reading notes… ${done}/${systems.length}`
              : unread === 0
                ? 'Read notes again'
                : done
                  ? `Read ${unread} new line${unread === 1 ? '' : 's'}`
                  : 'Read notes'}
          </button>
        )}
        {/* Shown as soon as a project is open: set it before adding a recording, whose frets are chosen for it. */}
        {project && (
          <button
            className="button"
            onClick={() => setTuningOpen(true)}
            title="Change each string's open note. Recordings added afterwards are fretted for this tuning"
          >
            Tuning: {presetName(doc.tuning) ?? describeTuning(doc.tuning)}
          </button>
        )}
        {recording && (
          <label className="instrument" title="How recordings are counted. Auto chooses from how the notes fall; the music can be written more than one way">
            Time
            <select
              value={recording.transcription?.timeSignature?.join('/') ?? 'auto'}
              onChange={(e) => {
                const v = e.target.value;
                doc.setRecordingCounting({
                  timeSignature: v === 'auto' ? undefined : (v.split('/').map(Number) as [number, number]),
                });
              }}
            >
              <option value="auto">
                Auto{!recording.transcription?.timeSignature && recording.timeSignature ? ` (${recording.timeSignature.join('/')})` : ''}
              </option>
              {TIME_SIGNATURES.map((ts) => (
                <option key={ts.join('/')} value={ts.join('/')}>
                  {ts.join('/')}
                </option>
              ))}
            </select>
          </label>
        )}
        {recording && (
          <label
            className="instrument"
            title="What finds the notes in recordings. The guitar model is trained on guitar and misses fewer notes, above all in chords; it takes longer. Compare by ear with the recording"
          >
            Notes by
            <select
              value={detector}
              disabled={doc.loading}
              onChange={(e) => {
                const edited = doc.sources.some((src, i) => src.transcription && Object.keys(doc.edits).some((id) => id.startsWith(`${i}:`)));
                if (edited && !window.confirm('Your corrections to notes in recordings will be lost. Save the project first if you want to keep them. Find the notes again?')) return;
                setSelection(null);
                void doc.setDetector(e.target.value as Detector);
              }}
            >
              <option value="basic-pitch">Basic Pitch</option>
              <option value="guitar">Guitar model</option>
            </select>
          </label>
        )}
        {recording && detector === 'basic-pitch' && (
          <label
            className="instrument"
            title="Keep the notes that were probably not played (quiet notes heard alongside louder ones, ringing notes heard again), which are left out otherwise. Compare by ear with the recording"
          >
            <input
              type="checkbox"
              checked={!!recording.transcription?.keepAllNotes}
              onChange={(e) => doc.setRecordingCounting({ keepAllNotes: e.target.checked || undefined })}
            />
            All notes
          </label>
        )}
        {recording && (
          <>
            <label className="toggle" title="Play each note of the tab as loud as it was heard, against the rest of the piece">
              <input type="checkbox" checked={playVelocity} onChange={(e) => setPlayVelocity(e.target.checked)} />
              Playback with velocity
            </label>
            <label className="toggle" title="Fret numbers of quiet notes light grey, loud ones black, against the rest of the piece">
              <input type="checkbox" checked={shading.loudness} onChange={(e) => shade({ loudness: e.target.checked })} />
              Show velocity
            </label>
            {detector === 'basic-pitch' && (
              <label
                className="toggle"
                title="Fret numbers of notes that were probably not played red, sure ones black. With All notes, those that would be left out show too"
              >
                <input type="checkbox" checked={shading.confidence} onChange={(e) => shade({ confidence: e.target.checked })} />
                Show confidence
              </label>
            )}
          </>
        )}
        {pages.length > 0 && (
          <>
            <button
              className={`button${editMode ? ' active' : ''}`}
              aria-pressed={editMode}
              onClick={() => {
                setEditMode((m) => !m);
                setSelection(null);
              }}
              title="Click a beat on the image to correct it"
            >
              {editMode ? 'Done editing' : 'Edit notes'}
            </button>
            <label className="toggle">
              <input type="checkbox" checked={showNotes} onChange={(e) => setShowNotes(e.target.checked)} />
              Show notes
            </label>
            <label className="toggle">
              <input type="checkbox" checked={showLayout} onChange={(e) => setShowLayout(e.target.checked)} />
              Show layout
            </label>
          </>
        )}
        <button className="button" onClick={() => setAboutOpen(true)} title="Licence and open-source acknowledgements">
          About
        </button>
      </header>

      {systems.length > 0 && (
        <Transport
          state={player.state}
          controls={player.controls}
          bpm={bpm}
          onBpm={setBpm}
          program={program}
          onProgram={setProgram}
          barLabel={(i) => barLabels[i] ?? String(i + 1)}
          hear={media ? { value: hear, onChange: setHear } : undefined}
          loopBars={loopBars}
          onLoopBars={setLoopBars}
          taps={
            recordingFile && {
              onTap,
              waiting: taps.flat().length,
              any: !!(recording?.transcription?.barTaps?.length || recording?.transcription?.placedTaps?.length || recording?.transcription?.barStarts?.length),
              problem: tapProblem,
              onUndo: doc.canUndoTaps(recordingFile)
                ? () => {
                    setSelection(null);
                    doc.undoTaps(recordingFile);
                  }
                : undefined,
              onClear: () => {
                setSelection(null);
                doc.clearTaps(recordingFile);
              },
            }
          }
        />
      )}

      <div className="workspace">
        <main
          ref={scrollerRef}
          className="pages"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            open(e.dataTransfer.files);
          }}
        >
          {pages.length === 0 ? (
            <p className="empty">
              {project
                ? 'Add or drop PNGs or PDFs of guitar tab, Guitar Pro / MusicXML files, or audio / video recordings of solo guitar.'
                : 'Start a new project, or open (or drop) a saved one.'}
            </p>
          ) : (
            pages.map((p, i) => (
              <Fragment key={p.index}>
                {doc.sources.length > 1 && doc.sources.some((s) => s.firstPage === p.index) && (
                  <p className="page-caption">{doc.sources.find((s) => s.firstPage === p.index)!.file.name}</p>
                )}
              <PageView
                page={p}
                systems={perPage[i].systems}
                bars={perPage[i].bars}
                showLayout={showLayout}
                showNotes={showNotes}
                showEdited={editMode}
                onBarClick={clickable ? onBarClick : undefined}
                clickTitle={editMode ? 'Edit this beat' : 'Play from here'}
                selected={sel && sel.scoreBar.page === p.index ? { bar: selection!.bar, beat: sel.beat } : undefined}
                range={range}
                taps={tapsByPage.get(p.index)}
                registerCursor={registerCursor}
                onReview={(index, action) =>
                  action === 'check' ? void doc.checkBars([index]) : doc.acceptBars([index])
                }
              />
              </Fragment>
            ))
          )}
        </main>

        {editMode && (
          range ? (
            <aside className="editor" aria-label="Bars">
              <header className="editor-head">
                <strong>
                  Bars {barLabels[range[0]] ?? range[0] + 1}–{barLabels[range[1]] ?? range[1] + 1}
                </strong>
                <span className="spacer" />
                <button className="mini" title="Close" onClick={() => setSelection(null)}>✕</button>
              </header>
              {barTools}
            </aside>
          ) : sel ? (
            <BeatEditor
              key={`${selection!.bar}`}
              scoreBar={sel.scoreBar}
              localBar={sel.localBar}
              bar={sel.bar}
              beatIndex={sel.beat}
              label={barLabels[selection!.bar] ?? String(selection!.bar + 1)}
              stringNames={stringNames}
              canRevert={sel.canRevert}
              onEdit={(fn, selectBeat) => {
                doc.edit(sel.system.index, fn);
                if (selectBeat !== undefined) setSelection({ bar: selection!.bar, beat: selectBeat });
              }}
              onRevert={() => doc.revertBar(sel.system.index, sel.localBar)}
              {...joinTools!}
              onStep={stepBeat}
              onHear={() => sel.beat !== null && player.controls.playBeat(selection!.bar, sel.beat)}
              onClose={() => setSelection(null)}
              barTools={barTools}
            />
          ) : (
            <aside className="editor editor-hint">
              <p>Click a beat on the image to edit it.</p>
              {doc.sources.some((src) => src.transcription || src.track !== undefined) && (
                <p className="muted">Shift-click a second bar to select several, to delete them.</p>
              )}
              {hasCuts && (
                <button className="button" onClick={doc.restoreBars} title="Bring back every bar deleted">
                  Restore deleted bars
                </button>
              )}
              <p className="muted">Bars outlined in red don't add up to their time signature.</p>
              <p className="muted">Bars outlined in amber were read with low confidence: ask Claude to check them, or accept them.</p>
            </aside>
          )
        )}
      </div>

      <TrackDialog request={trackRequest} />
      <AboutDialog open={aboutOpen} onClose={() => setAboutOpen(false)} />
      <TuningDialog open={tuningOpen} tuning={doc.tuning} onChange={doc.setTuning} onClose={() => setTuningOpen(false)} />

      <ExportDialog
        open={exportOpen}
        barLabels={barLabels}
        defaultTitle={baseName}
        hasNotes={score.bars.map((b) => !!b.bar?.beats.length)}
        onExport={runExport}
        onClose={() => setExportOpen(false)}
      />
    </div>
  );
}
