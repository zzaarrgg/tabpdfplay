import { useEffect, useRef, useState } from 'react';

export type ExportFormat = 'png' | 'pdf' | 'gp' | 'musicxml' | 'sheet' | 'midi';

export interface ExportOptions {
  /** PDF: start a new page at the page breaks the user set. */
  pageBreaks: boolean;
}

interface Props {
  open: boolean;
  /** Printed bar number (or position) for each bar index. */
  barLabels: string[];
  defaultTitle: string;
  /** True for bars whose notes have been read (or entered). */
  hasNotes: boolean[];
  onExport(format: ExportFormat, from: number, to: number, title: string, opts: ExportOptions): Promise<void>;
  onClose(): void;
}

const FORMATS: { format: ExportFormat; label: string; hint: string; needsNotes: boolean }[] = [
  { format: 'png', label: 'Image (.png)', hint: 'The selected bars cut from your image, with the title on top', needsNotes: false },
  {
    format: 'pdf',
    label: 'PDF (.pdf)',
    hint: 'The selected bars cut from your image on A4 pages, numbered "Page x of y". Lines of tab are never split across pages',
    needsNotes: false,
  },
  { format: 'gp', label: 'Guitar Pro (.gp)', hint: 'Opens in Guitar Pro 7/8, MuseScore 4 and TuxGuitar', needsNotes: true },
  { format: 'musicxml', label: 'MusicXML (tab)', hint: 'Tab staff with string and fret for every note; opens in most notation apps', needsNotes: true },
  {
    format: 'sheet',
    label: 'MusicXML (notation + tab)',
    hint: 'Sheet music: standard notation above the tab. Open it in MuseScore to print or save as PDF',
    needsNotes: true,
  },
  { format: 'midi', label: 'MIDI (.mid)', hint: 'The notes as played, for any music app or DAW', needsNotes: true },
];

export function ExportDialog({ open, barLabels, defaultTitle, hasNotes, onExport, onClose }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const [title, setTitle] = useState(defaultTitle);
  const [from, setFrom] = useState(0);
  const [to, setTo] = useState(Math.max(0, barLabels.length - 1));
  const [pageBreaks, setPageBreaks] = useState(false);
  const [busy, setBusy] = useState<ExportFormat | null>(null);
  const [error, setError] = useState<string>();

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      setTitle(defaultTitle);
      setFrom(0);
      setTo(Math.max(0, barLabels.length - 1));
      setError(undefined);
      d.showModal();
    } else if (!open && d.open) d.close();
  }, [open, defaultTitle, barLabels.length]);

  const lo = Math.min(from, to);
  const hi = Math.max(from, to);
  const unread = hasNotes.slice(lo, hi + 1).filter((h) => !h).length;

  const run = async (format: ExportFormat) => {
    setBusy(format);
    setError(undefined);
    try {
      await onExport(format, lo, hi, title, { pageBreaks });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const options = barLabels.map((label, i) => (
    <option key={i} value={i}>
      {label}
    </option>
  ));

  return (
    <dialog ref={ref} className="dialog" onClose={onClose} aria-labelledby="export-title">
      <h2 id="export-title">Export</h2>
      <label className="field">
        Title
        <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Intro riff" />
      </label>
      <div className="field-row">
        <label className="field">
          From bar
          <select value={from} onChange={(e) => setFrom(Number(e.target.value))}>{options}</select>
        </label>
        <label className="field">
          To bar
          <select value={to} onChange={(e) => setTo(Number(e.target.value))}>{options}</select>
        </label>
      </div>
      <p className="muted small">
        {hi - lo + 1} bar{hi - lo === 0 ? '' : 's'}
        {unread > 0 && ` · ${unread} without notes read yet (they export as rests)`}
      </p>
      <label className="toggle export-option">
        <input type="checkbox" checked={pageBreaks} onChange={(e) => setPageBreaks(e.target.checked)} />
        PDF: respect page breaks
      </label>
      <div className="export-buttons">
        {FORMATS.map((f) => (
          <button
            key={f.format}
            className="button"
            title={f.hint}
            disabled={busy !== null || (f.needsNotes && unread === hi - lo + 1)}
            onClick={() => run(f.format)}
          >
            {busy === f.format ? 'Exporting…' : f.label}
          </button>
        ))}
      </div>
      {error && <p className="error">{error}</p>}
      <div className="dialog-foot">
        <button className="button" onClick={onClose}>
          Close
        </button>
      </div>
    </dialog>
  );
}
