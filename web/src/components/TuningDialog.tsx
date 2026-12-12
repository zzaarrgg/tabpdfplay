import { useEffect, useRef, useState } from 'react';
import { describeTuning, noteName, noteRange, presetName, TUNING_PRESETS, type Tuning } from '../model/tuning';

interface Props {
  open: boolean;
  tuning: Tuning;
  onChange(tuning: Tuning): void;
  onClose(): void;
}

/** Pick a preset tuning or set each string's open note. Changes apply immediately. */
export function TuningDialog({ open, tuning, onChange, onClose }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const [before, setBefore] = useState(tuning);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      setBefore(tuning);
      d.showModal();
    } else if (!open && d.open) d.close();
    // Only react to opening/closing; `tuning` changes while open are the user's edits.
  }, [open]);

  const preset = presetName(tuning);
  const setString = (string: number, midi: number) => onChange(tuning.map((n, i) => (i === string - 1 ? midi : n)));

  return (
    <dialog ref={ref} className="dialog" onClose={onClose} aria-labelledby="tuning-title">
      <h2 id="tuning-title">Tuning</h2>
      <label className="field">
        Preset
        <select
          value={preset ?? ''}
          onChange={(e) => {
            const p = TUNING_PRESETS.find((t) => t.name === e.target.value);
            if (p) onChange([...p.tuning]);
          }}
        >
          {!preset && <option value="">Custom ({describeTuning(tuning)})</option>}
          {TUNING_PRESETS.map((p) => (
            <option key={p.name} value={p.name}>
              {p.name} — {describeTuning(p.tuning)}
            </option>
          ))}
        </select>
      </label>

      <p className="muted small">Open note of each string, top line of the tab first.</p>
      <div className="tuning-strings">
        {tuning.map((midi, i) => {
          const string = i + 1;
          return (
            <label key={string} className="tuning-string">
              <span>
                String {string}
                {string === 1 ? ' (top line)' : string === 6 ? ' (bottom line)' : ''}
              </span>
              <select value={midi} onChange={(e) => setString(string, Number(e.target.value))}>
                {noteRange(string).map((n) => (
                  <option key={n} value={n}>
                    {noteName(n)}
                  </option>
                ))}
              </select>
            </label>
          );
        })}
      </div>

      <div className="dialog-foot">
        <button
          className="button"
          onClick={() => {
            onChange(before);
            onClose();
          }}
        >
          Cancel
        </button>
        <button className="button primary" onClick={onClose}>
          Done
        </button>
      </div>
    </dialog>
  );
}
