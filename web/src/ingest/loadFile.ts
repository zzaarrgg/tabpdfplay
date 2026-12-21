import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

/** One page of the loaded tab, rasterised to a canvas. */
export interface Page {
  index: number;
  canvas: HTMLCanvasElement;
  /** Pages we drew ourselves: what is on it, to tell whether drawing again changes it. */
  content?: string;
}

/** Pixels per PDF point when drawing PDF pages. */
export const PDF_SCALE = 2;

export const isPdfFile = (file: File) => file.type === 'application/pdf' || /\.pdf$/i.test(file.name);

/** Draw the file's pages; for a PDF, `only` limits it to those pages (0-based). */
export async function loadFile(file: File, only?: number[]): Promise<Page[]> {
  return isPdfFile(file) ? loadPdf(file, only) : [await loadImage(file)];
}

async function loadImage(file: File): Promise<Page> {
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext('2d')!;
  // Flatten transparency onto white so pixel analysis sees ink-on-paper.
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  return { index: 0, canvas };
}

async function loadPdf(file: File, only?: number[]): Promise<Page[]> {
  const task = pdfjs.getDocument({ data: await file.arrayBuffer() });
  const doc = await task.promise;
  const pages: Page[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    if (only && !only.includes(i - 1)) continue;
    const page = await doc.getPage(i);
    const viewport = page.getViewport({ scale: PDF_SCALE });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvas, canvasContext: ctx, viewport }).promise;
    pages.push({ index: pages.length, canvas });
  }
  await task.destroy();
  return pages;
}
