// Builds small PDFs for tests, laid out like a GW rules page: big headings, small body text.
import { PDFDocument, StandardFonts } from "pdf-lib";

export interface FixtureLine {
  text: string;
  size: number;
}

export async function makePdf(pages: FixtureLine[][]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const lines of pages) {
    const page = doc.addPage([595, 842]);
    let y = 800;
    for (const l of lines) {
      page.drawText(l.text, { x: 40, y, size: l.size, font });
      y -= l.size * 1.6;
    }
  }
  return doc.save();
}
