import { useEffect, useState } from 'react';

interface Props {
  /** Bars selected (one, or a range), as shown to the user, e.g. "12" or "12–15". */
  label: string;
  count: number;
  /** Why these bars can't be changed here, if they can't (e.g. not from a recording). */
  unavailable?: string;
  /** Single bar only: its section title and whether it starts a page. */
  section?: string;
  pageBreak?: boolean;
  lineBreak?: boolean;
  /** The first bar of a recording can't start a new page (it already does). */
  canPageBreak: boolean;
  onDelete(): void;
  onSection(title: string): void;
  onPageBreak(on: boolean): void;
  onLineBreak(on: boolean): void;
}

/** Deleting bars, and the section title and page break of a bar (recordings only). */
export function BarTools(p: Props) {
  const single = p.count === 1;
  const [title, setTitle] = useState(p.section ?? '');
  useEffect(() => setTitle(p.section ?? ''), [p.section, p.label]);
  const commit = () => {
    if (title.trim() !== (p.section ?? '')) p.onSection(title);
  };

  return (
    <fieldset className="editor-group">
      <legend>{single ? 'Bar' : `${p.count} bars`}</legend>
      {p.unavailable ? (
        <p className="muted">{p.unavailable}</p>
      ) : (
        <>
          {single && (
            <>
              <div className="editor-row">
                <label>
                  Section title
                  <input
                    type="text"
                    value={title}
                    placeholder="e.g. Intro, A, Chorus"
                    onChange={(e) => setTitle(e.target.value)}
                    onBlur={commit}
                    onKeyDown={(e) => e.key === 'Enter' && commit()}
                  />
                </label>
              </div>
              <div className="editor-row checks">
                <label title={p.canPageBreak ? 'Start a new line of tab with this bar' : 'The first bar already starts a line'}>
                  <input
                    type="checkbox"
                    checked={!!p.lineBreak}
                    disabled={!p.canPageBreak}
                    onChange={(e) => p.onLineBreak(e.target.checked)}
                  />
                  New line
                </label>
                <label title={p.canPageBreak ? 'Start a new page with this bar' : 'The first bar already starts a page'}>
                  <input
                    type="checkbox"
                    checked={!!p.pageBreak}
                    disabled={!p.canPageBreak}
                    onChange={(e) => p.onPageBreak(e.target.checked)}
                  />
                  New page
                </label>
              </div>
            </>
          )}
          <div className="editor-row">
            <button
              className="button danger"
              onClick={p.onDelete}
              title="Remove from the tab; playing the recording skips the part they played. Restore brings them back"
            >
              Delete {single ? `bar ${p.label}` : `bars ${p.label}`}
            </button>
          </div>
          {single && <p className="muted">Shift-click another bar to select several.</p>}
        </>
      )}
    </fieldset>
  );
}
