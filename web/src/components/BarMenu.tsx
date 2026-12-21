import { useEffect, useRef, useState } from 'react';

/** One thing the menu can do; `run` closes the menu after. */
export interface BarMenuItem {
  label: string;
  title?: string;
  /** Shortcut shown on the right, e.g. "R". */
  keys?: string;
  danger?: boolean;
  run(): void;
}

interface Props {
  /** Where it was opened, in screen pixels. */
  at: { x: number; y: number };
  heading: string;
  items: BarMenuItem[];
  /** Single bar of a recording or score file: its section title, to edit in place. */
  section?: { title: string; onChange(title: string): void };
  /** Why bar changes aren't offered, if they aren't. */
  note?: string;
  onClose(): void;
}

/** The menu a right-click on a bar opens: what can be done to it (or to the bars selected). */
export function BarMenu({ at, heading, items, section, note, onClose }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [title, setTitle] = useState(section?.title ?? '');
  const [pos, setPos] = useState(at);

  // Keep it on the screen.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({ x: Math.max(4, Math.min(at.x, window.innerWidth - r.width - 4)), y: Math.max(4, Math.min(at.y, window.innerHeight - r.height - 4)) });
  }, [at]);

  // Closes on a click elsewhere, Esc, scrolling or resizing.
  useEffect(() => {
    const away = (e: Event) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('pointerdown', away, true);
    window.addEventListener('keydown', key, true);
    window.addEventListener('resize', onClose);
    document.addEventListener('scroll', onClose, true);
    return () => {
      window.removeEventListener('pointerdown', away, true);
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('resize', onClose);
      document.removeEventListener('scroll', onClose, true);
    };
  }, [onClose]);

  const commit = () => {
    if (section && title.trim() !== section.title) section.onChange(title);
  };

  return (
    <div ref={ref} className="bar-menu" role="menu" style={{ left: pos.x, top: pos.y }} onContextMenu={(e) => e.preventDefault()}>
      <div className="bar-menu-head">{heading}</div>
      {section && (
        <label className="bar-menu-section">
          Section title
          <input
            type="text"
            value={title}
            placeholder="e.g. Intro, A, Chorus"
            onChange={(e) => setTitle(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                commit();
                onClose();
              }
            }}
          />
        </label>
      )}
      {items.map((item) => (
        <button
          key={item.label}
          role="menuitem"
          className={item.danger ? 'danger' : undefined}
          title={item.title}
          onClick={() => {
            item.run();
            onClose();
          }}
        >
          <span>{item.label}</span>
          {item.keys && <kbd>{item.keys}</kbd>}
        </button>
      ))}
      {note && <p className="muted">{note}</p>}
    </div>
  );
}
