/** Draw a range of bars from the original image as a new, titled PNG. */
import type { Page } from '../ingest/loadFile';
import type { SystemRef } from '../ingest/analyse';
import { sectionLayout } from './section';

export async function sectionImage(
  pages: Page[],
  systems: SystemRef[],
  from: number,
  to: number,
  title: string,
): Promise<Blob> {
  const layout = sectionLayout(systems, from, to);
  const canvas = document.createElement('canvas');
  canvas.width = layout.width;
  canvas.height = layout.height;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  if (title.trim()) {
    ctx.fillStyle = '#1d1d1f';
    ctx.font = `600 ${layout.titleSize}px system-ui, -apple-system, 'Segoe UI', sans-serif`;
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(title.trim(), layout.rows[0]?.x ?? 0, layout.titleY, layout.width - (layout.rows[0]?.x ?? 0) * 2);
  }

  for (const row of layout.rows) {
    const page = pages.find((p) => p.index === row.page);
    if (!page) continue;
    const { x, y, w, h } = row.src;
    ctx.drawImage(page.canvas, x, y, w, h, row.x, row.y, w, h);
  }

  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not create the image'))), 'image/png'),
  );
}
