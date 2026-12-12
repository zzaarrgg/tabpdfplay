/**
 * PDF export: the selected bars cut from the user's pages (as the PNG export does), laid
 * out on numbered A4 pages (section.ts pagedLayout).
 *
 * Each page is drawn to a canvas and stored in the PDF as one losslessly compressed image,
 * by a small PDF writer here, so no PDF library is needed.
 */
import type { Page } from '../ingest/loadFile';
import type { SystemRef } from '../ingest/analyse';
import { pagedLayout } from './section';

/** A4 in PDF points. */
const A4_POINTS: [number, number] = [595.28, 841.89];

export async function sectionPdf(
  pages: Page[],
  systems: SystemRef[],
  marks: readonly { pageBreak?: boolean }[],
  from: number,
  to: number,
  title: string,
): Promise<Uint8Array<ArrayBuffer>> {
  const heading = title.trim();
  const layout = pagedLayout(systems, marks, from, to, !!heading);
  const total = layout.pages.length;
  const font = `system-ui, -apple-system, 'Segoe UI', sans-serif`;
  const images: PdfImage[] = [];

  for (const [k, rows] of layout.pages.entries()) {
    const canvas = document.createElement('canvas');
    canvas.width = layout.width;
    canvas.height = layout.height;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    if (k === 0 && heading) {
      const x = rows[0]?.x ?? 0;
      ctx.fillStyle = '#1d1d1f';
      ctx.font = `600 ${layout.titleSize}px ${font}`;
      ctx.fillText(heading, x, layout.titleY, layout.width - x * 2);
    }
    for (const row of rows) {
      const page = pages.find((p) => p.index === row.page);
      if (!page) continue;
      const { x, y, w, h } = row.src;
      ctx.drawImage(page.canvas, x, y, w, h, row.x, row.y, w, h);
    }
    ctx.fillStyle = '#6e6e73';
    ctx.font = `${layout.footerSize}px ${font}`;
    ctx.textAlign = 'center';
    ctx.fillText(`Page ${k + 1} of ${total}`, layout.width / 2, layout.footerY);

    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    images.push({ width: canvas.width, height: canvas.height, rgb: rgbOf(data) });
  }
  return buildPdf(images, { title: heading, pageSize: A4_POINTS });
}

/** RGBA pixels to RGB. */
function rgbOf(rgba: Uint8ClampedArray): Uint8Array {
  const out = new Uint8Array((rgba.length / 4) * 3);
  for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
    out[j] = rgba[i];
    out[j + 1] = rgba[i + 1];
    out[j + 2] = rgba[i + 2];
  }
  return out;
}

// ---------------------------------------------------------------------------
// A minimal PDF writer: one full-page image per page.

export interface PdfImage {
  width: number;
  height: number;
  /** Pixels, 3 bytes each, row by row from the top. */
  rgb: Uint8Array;
}

async function deflate(data: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** A PDF text string; UTF-16 (as hex) when it isn't plain ASCII. */
function pdfString(s: string): string {
  if (/^[\x20-\x7e]*$/.test(s)) return `(${s.replace(/[\\()]/g, (c) => `\\${c}`)})`;
  let hex = 'FEFF';
  for (let i = 0; i < s.length; i++) hex += s.charCodeAt(i).toString(16).padStart(4, '0').toUpperCase();
  return `<${hex}>`;
}

/** Build a PDF with one page per image, each image filling a page of `pageSize` points. */
export async function buildPdf(images: PdfImage[], opts: { title?: string; pageSize: [number, number] }): Promise<Uint8Array<ArrayBuffer>> {
  const [pw, ph] = opts.pageSize;
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [];
  let length = 0;
  const put = (part: string | Uint8Array) => {
    const bytes = typeof part === 'string' ? enc.encode(part) : part;
    chunks.push(bytes);
    length += bytes.length;
  };
  const object = (id: number, body: string, stream?: Uint8Array) => {
    offsets[id] = length;
    put(`${id} 0 obj\n${body}\n`);
    if (stream) {
      put('stream\n');
      put(stream);
      put('\nendstream\n');
    }
    put('endobj\n');
  };

  // Objects: 1 catalog, 2 page tree, 3 info, then per page: page, content, image.
  const pageId = (k: number) => 4 + k * 3;
  put('%PDF-1.4\n');
  put(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a])); // marks the file as binary
  object(1, '<< /Type /Catalog /Pages 2 0 R >>');
  object(2, `<< /Type /Pages /Kids [${images.map((_, k) => `${pageId(k)} 0 R`).join(' ')}] /Count ${images.length} >>`);
  object(3, `<< /Producer (TabPdfPlay)${opts.title ? ` /Title ${pdfString(opts.title)}` : ''} >>`);
  for (const [k, img] of images.entries()) {
    const id = pageId(k);
    const content = enc.encode(`q ${pw} 0 0 ${ph} 0 0 cm /Im0 Do Q`);
    const pixels = await deflate(img.rgb);
    object(id, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pw} ${ph}] /Resources << /XObject << /Im0 ${id + 2} 0 R >> >> /Contents ${id + 1} 0 R >>`);
    object(id + 1, `<< /Length ${content.length} >>`, content);
    object(
      id + 2,
      `<< /Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${pixels.length} >>`,
      pixels,
    );
  }

  const count = pageId(images.length);
  const xref = length;
  put(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (let id = 1; id < count; id++) put(`${String(offsets[id]).padStart(10, '0')} 00000 n \n`);
  put(`trailer\n<< /Size ${count} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${xref}\n%%EOF\n`);

  const out = new Uint8Array(length);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}
