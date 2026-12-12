import { useEffect, useRef, useState } from 'react';
import type { TrackInfo } from '../ingest/scoreFile';

export interface TrackRequest {
  fileName: string;
  tracks: TrackInfo[];
  resolve(track: number | null): void;
}

/** Asks which track of a Guitar Pro / MusicXML file to show and play. */
export function TrackDialog({ request }: { request: TrackRequest | null }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [choice, setChoice] = useState<number | null>(null);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (request && !d.open) {
      setChoice(request.tracks.find((t) => t.playable)?.index ?? null);
      d.showModal();
    } else if (!request && d.open) d.close();
  }, [request]);

  const finish = (track: number | null) => request?.resolve(track);

  return (
    <dialog
      ref={ref}
      className="dialog"
      aria-labelledby="track-title"
      onCancel={(e) => {
        e.preventDefault();
        finish(null);
      }}
    >
      <h2 id="track-title">Choose a track</h2>
      <p className="muted small">{request?.fileName} has several tracks. Which one should be shown and played?</p>
      <div className="track-list" role="radiogroup">
        {request?.tracks.map((t) => (
          <label key={t.index} className={`track${t.playable ? '' : ' disabled'}`}>
            <input
              type="radio"
              name="track"
              disabled={!t.playable}
              checked={choice === t.index}
              onChange={() => setChoice(t.index)}
            />
            <span>{t.name}</span>
            <span className="muted">{t.strings ? `${t.strings} strings` : 'drums'}{t.playable ? '' : ' · not supported'}</span>
          </label>
        ))}
      </div>
      <div className="dialog-foot">
        <button className="button" onClick={() => finish(null)}>
          Cancel
        </button>
        <button className="button primary" disabled={choice === null} onClick={() => finish(choice)}>
          Add
        </button>
      </div>
    </dialog>
  );
}
