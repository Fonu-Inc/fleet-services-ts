import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage, type RGB } from 'pdf-lib';
import type { MailAttachment } from '@shared/mailer';
import {
  effectiveInvoiceStatus,
  outstandingKobo,
  planFactsOf,
  type InvoiceStatus,
  type InvoiceWithLines,
} from '@auth/onboarding/domain/invoice.repository';
import { koboToNgn } from '@auth/onboarding/domain/quotation-totals';
import { billingPeriodLabel } from '@auth/onboarding/application/use-cases/billing/tenant-invoice-views';

import { SUPPORT_EMAIL } from '@shared/mailer';

// Same layout as the web app's invoice and receipt (apps/main/src/lib/receiptPdf.ts), in millimetres.
const MM = 72 / 25.4;
const PAGE_W = 210;
const PAGE_H = 297;
const MARGIN = 16;
const RIGHT = PAGE_W - MARGIN;
const CONTENT_W = PAGE_W - 2 * MARGIN;
const FOOTER_TOP = PAGE_H - 24;
const TABLE_BOTTOM = FOOTER_TOP - 6;

const YELLOW = rgb(1, 204 / 255, 0);
const YELLOW_SOFT = rgb(1, 247 / 255, 214 / 255);
const INK = rgb(17 / 255, 17 / 255, 17 / 255);
const MUTED = rgb(110 / 255, 110 / 255, 110 / 255);
const LINE = rgb(228 / 255, 228 / 255, 228 / 255);
const ROW_ALT = rgb(250 / 255, 250 / 255, 250 / 255);
const FOOTER_TEXT = rgb(200 / 255, 200 / 255, 200 / 255);
const WHITE = rgb(1, 1, 1);

const STATUS_LABEL: Record<InvoiceStatus, string> = {
  draft: 'Draft',
  issued: 'Pending',
  partially_paid: 'Partially Paid',
  paid: 'Paid',
  overdue: 'Overdue',
  cancelled: 'Cancelled',
};

const STATUS_TONE: Record<InvoiceStatus, { fill: RGB; text: RGB }> = {
  paid: { fill: rgb(220 / 255, 252 / 255, 231 / 255), text: rgb(21 / 255, 128 / 255, 61 / 255) },
  issued: { fill: rgb(254 / 255, 243 / 255, 199 / 255), text: rgb(180 / 255, 83 / 255, 9 / 255) },
  partially_paid: { fill: rgb(254 / 255, 243 / 255, 199 / 255), text: rgb(180 / 255, 83 / 255, 9 / 255) },
  overdue: { fill: rgb(254 / 255, 226 / 255, 226 / 255), text: rgb(185 / 255, 28 / 255, 28 / 255) },
  draft: { fill: rgb(241 / 255, 241 / 255, 241 / 255), text: rgb(82 / 255, 82 / 255, 82 / 255) },
  cancelled: { fill: rgb(241 / 255, 241 / 255, 241 / 255), text: rgb(82 / 255, 82 / 255, 82 / 255) },
};

const amount = new Intl.NumberFormat('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
// The standard fonts have no naira glyph, so amounts carry the currency code, as on the web.
const ngn = (kobo: number) => `NGN ${amount.format(koboToNgn(kobo))}`;
const dayLabel = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const formatDay = (date: string) => dayLabel.format(new Date(`${date}T12:00:00Z`));
const generated = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Africa/Lagos',
});

export type InvoicePdfInput = {
  invoice: InvoiceWithLines;
  /** Lagos date the status is judged on. */
  today: string;
  /** End of the licence a renewal invoice extends, as the web invoice view gets it. */
  periodEnd?: string | null;
  generatedAt?: Date;
  /** Admin Support Preferences contact; the platform default when omitted. */
  support?: { email: string; phone?: string | null };
};

export function invoicePdfFilename(invoiceNumber: string): string {
  return `Invoice-${invoiceNumber}.pdf`;
}

export async function invoicePdfAttachment(input: InvoicePdfInput): Promise<MailAttachment> {
  return {
    filename: invoicePdfFilename(input.invoice.number),
    contentType: 'application/pdf',
    contentBase64: (await renderInvoicePdf(input)).toString('base64'),
  };
}

export async function renderInvoicePdf(input: InvoicePdfInput): Promise<Buffer> {
  const { invoice } = input;
  const pdf = await PDFDocument.create();
  pdf.setTitle(`Invoice ${invoice.number}`);
  pdf.setProducer('FleetPro');
  const canvas = new Canvas(pdf, await pdf.embedFont(StandardFonts.Helvetica), await pdf.embedFont(StandardFonts.HelveticaBold));

  canvas.rect(0, 0, PAGE_W, 36, { fill: YELLOW });
  canvas.fillRoundedRect(MARGIN, 11, 11, 11, 2, INK);
  canvas.text('F', MARGIN + 5.5, 18.8, { size: 13, bold: true, color: YELLOW, align: 'center' });
  canvas.text('FleetPro', MARGIN + 15, 18.5, { size: 20, bold: true });
  canvas.text('Fleet management, powered by MTN Nigeria', MARGIN + 15, 24, { size: 8.5 });
  canvas.text('INVOICE', RIGHT, 18.5, { size: 22, bold: true, align: 'right' });
  canvas.text(invoice.number, RIGHT, 25, { size: 10, align: 'right' });

  const colW = (CONTENT_W - 12) / 3;
  const cols = [MARGIN, MARGIN + colW + 6, MARGIN + (colW + 6) * 2];
  const top = 50;
  const block = (x: number, label: string, lines: Array<{ text: string; bold?: boolean }>) => {
    canvas.text(label, x, top, { size: 7.5, bold: true, color: MUTED });
    let y = top + 6;
    for (const line of lines) {
      const size = line.bold ? 10.5 : 9;
      for (const part of canvas.wrapText(line.text, colW, size, line.bold)) {
        canvas.text(part, x, y, { size, bold: line.bold });
        y += line.bold ? 5 : 4.4;
      }
    }
    return y;
  };
  const supportEmail = input.support?.email || SUPPORT_EMAIL;
  const supportPhone = input.support?.phone || null;
  const fromEnd = block(cols[0], 'FROM', [
    { text: 'FleetPro', bold: true },
    { text: 'Lagos, Nigeria' },
    { text: supportEmail },
    ...(supportPhone ? [{ text: supportPhone }] : []),
  ]);
  const billedEnd = block(cols[1], 'BILLED TO', [{ text: invoice.customerName, bold: true }, { text: invoice.billingEmail }]);

  const status = effectiveInvoiceStatus(invoice, input.today);
  canvas.text('DETAILS', cols[2], top, { size: 7.5, bold: true, color: MUTED });
  let detailY = top + 6;
  for (const [label, value] of [
    ['Invoice no.', invoice.number],
    ['Issue date', formatDay(invoice.issueDate)],
    ['Due date', formatDay(invoice.dueDate)],
  ]) {
    canvas.text(label, cols[2], detailY, { size: 8, color: MUTED });
    canvas.text(value, cols[2] + colW, detailY, { size: 8.5, bold: true, align: 'right' });
    detailY += 4.6;
  }
  const tone = STATUS_TONE[status];
  const stamp = STATUS_LABEL[status].toUpperCase();
  const stampW = canvas.width(stamp, 8, true) + 8;
  canvas.fillRoundedRect(cols[2] + colW - stampW, detailY - 1, stampW, 6.5, 3.2, tone.fill);
  canvas.text(stamp, cols[2] + colW - stampW / 2, detailY + 3.3, { size: 8, bold: true, color: tone.text, align: 'center' });
  canvas.text('Status', cols[2], detailY + 3.3, { size: 8, color: MUTED });
  detailY += 8;

  let y = Math.max(fromEnd, billedEnd, detailY) + 6;
  const plan = planFactsOf(invoice.lines);
  const isRenewal = invoice.lines.some((line) => line.isRenewal);
  const period = billingPeriodLabel(invoice, { isRenewal, periodEnd: input.periodEnd ?? null, plan });
  const paid = status === 'paid';
  canvas.fillRoundedRect(MARGIN, y, CONTENT_W, 20, 3, YELLOW_SOFT);
  canvas.rect(MARGIN, y, 1.6, 20, { fill: YELLOW });
  canvas.text(paid ? 'TOTAL' : 'AMOUNT DUE', MARGIN + 7, y + 7.5, { size: 8, bold: true, color: MUTED });
  canvas.text(ngn(paid ? invoice.totalKobo : outstandingKobo(invoice)), MARGIN + 7, y + 15.5, { size: 17, bold: true });
  const summary = [plan?.name && `${plan.name} plan`, period].filter(Boolean).join(' - ');
  if (summary) canvas.text(canvas.fit(summary, 9, CONTENT_W * 0.55), RIGHT - 6, y + 11.5, { size: 9, align: 'right' });
  y += 28;

  let ty = canvas.table(
    y,
    invoice.lines.map((line) => [
      line.name,
      String(line.quantity),
      ngn(line.unitPriceKobo),
      ngn(line.quantity * line.unitPriceKobo),
    ]),
  ) + 8;

  if (ty + 60 > TABLE_BOTTOM) {
    canvas.addPage();
    ty = MARGIN + 8;
  }
  const totalsX = RIGHT - 80;
  const totalsRow = (label: string, value: string, strong = false) => {
    if (strong) {
      canvas.line(totalsX, ty - 3.2, RIGHT, ty - 3.2, LINE, 0.3);
      ty += 1.5;
    }
    canvas.text(label, totalsX, ty, { size: strong ? 10 : 9, bold: strong, color: strong ? INK : MUTED });
    canvas.text(value, RIGHT, ty, { size: strong ? 11 : 9, bold: strong, align: 'right' });
    ty += strong ? 8 : 6.5;
  };
  totalsRow('Subtotal', ngn(invoice.subtotalKobo));
  if (invoice.discountKobo) totalsRow('Discount', `-${ngn(invoice.discountKobo)}`);
  if (invoice.taxKobo) totalsRow(`VAT (${(invoice.taxRateBp / 100).toFixed(1)}%)`, ngn(invoice.taxKobo));
  totalsRow('Total', ngn(invoice.totalKobo), true);
  totalsRow('Paid', ngn(invoice.amountPaidKobo));
  totalsRow('Outstanding', ngn(outstandingKobo(invoice)));

  const note = outstandingKobo(invoice) > 0
    ? `Please pay ${ngn(outstandingKobo(invoice))} by ${formatDay(invoice.dueDate)} from Billing > Invoices in your FleetPro account.`
    : 'Paid in full. Thank you.';
  const noteLines = canvas.wrapText(note, CONTENT_W - 12, 9);
  const noteY = ty + 4;
  const noteH = noteLines.length * 4.6 + 14;
  if (noteY + noteH <= FOOTER_TOP - 6) {
    canvas.strokeRoundedRect(MARGIN, noteY, CONTENT_W, noteH, 3, LINE, 0.3);
    canvas.text('NOTES', MARGIN + 6, noteY + 7, { size: 7.5, bold: true, color: MUTED });
    noteLines.forEach((text, i) => canvas.text(text, MARGIN + 6, noteY + 12.5 + i * 4.6, { size: 9 }));
  }

  const generatedAt = `${generated.format(input.generatedAt ?? new Date())} WAT`;
  canvas.pages.forEach((page, i) => {
    canvas.on(page).rect(0, FOOTER_TOP, PAGE_W, PAGE_H - FOOTER_TOP, { fill: INK });
    canvas.rect(0, FOOTER_TOP, PAGE_W, 1.2, { fill: YELLOW });
    canvas.text('Need help?', MARGIN, FOOTER_TOP + 8.5, { size: 9, bold: true, color: WHITE });
    const help = supportPhone ? `Email ${supportEmail} or call ${supportPhone}` : `Email ${supportEmail}`;
    canvas.text(`${help} and quote ${invoice.number}.`, MARGIN, FOOTER_TOP + 13.5, { size: 8, color: FOOTER_TEXT });
    canvas.text('This invoice is electronically generated and is valid without a signature.', MARGIN, FOOTER_TOP + 18, { size: 8, color: FOOTER_TEXT });
    canvas.text(`Generated ${generatedAt}`, RIGHT, FOOTER_TOP + 8.5, { size: 8, color: FOOTER_TEXT, align: 'right' });
    canvas.text(`Page ${i + 1} of ${canvas.pages.length}`, RIGHT, FOOTER_TOP + 13.5, { size: 8, color: FOOTER_TEXT, align: 'right' });
  });

  return Buffer.from(await pdf.save());
}

type TextOptions = { size: number; bold?: boolean; color?: RGB; align?: 'left' | 'right' | 'center' };

/** Draws in millimetres from the top-left, like jsPDF. */
class Canvas {
  readonly pages: PDFPage[] = [];
  private page: PDFPage;

  constructor(
    private readonly pdf: PDFDocument,
    private readonly regular: PDFFont,
    private readonly bold: PDFFont,
  ) {
    this.page = this.addPage();
  }

  addPage(): PDFPage {
    this.page = this.pdf.addPage([PAGE_W * MM, PAGE_H * MM]);
    this.pages.push(this.page);
    return this.page;
  }

  on(page: PDFPage): this {
    this.page = page;
    return this;
  }

  width(text: string, size: number, bold = false): number {
    return (bold ? this.bold : this.regular).widthOfTextAtSize(winAnsi(text), size) / MM;
  }

  /** Shortens text to fit a width, so it never runs into the column beside it. */
  fit(value: string, size: number, maxWidth: number, bold = false): string {
    let text = winAnsi(value);
    if (this.width(text, size, bold) <= maxWidth) return text;
    while (text.length > 1 && this.width(`${text}...`, size, bold) > maxWidth) text = text.slice(0, -1);
    return `${text.trimEnd()}...`;
  }

  text(value: string, x: number, y: number, options: TextOptions): void {
    const text = winAnsi(value);
    const width = this.width(text, options.size, options.bold);
    const left = options.align === 'right' ? x - width : options.align === 'center' ? x - width / 2 : x;
    this.page.drawText(text, {
      x: left * MM,
      y: (PAGE_H - y) * MM,
      size: options.size,
      font: options.bold ? this.bold : this.regular,
      color: options.color ?? INK,
    });
  }

  rect(x: number, y: number, w: number, h: number, style: { fill?: RGB; border?: RGB; borderWidth?: number }): void {
    this.page.drawRectangle({
      x: x * MM,
      y: (PAGE_H - y - h) * MM,
      width: w * MM,
      height: h * MM,
      color: style.fill,
      borderColor: style.border,
      borderWidth: style.border ? (style.borderWidth ?? 0.1) * MM : undefined,
    });
  }

  private roundedPath(x: number, y: number, w: number, h: number, r: number): string {
    const [l, t, rt, b] = [x * MM, y * MM, (x + w) * MM, (y + h) * MM];
    const k = r * MM;
    return `M ${l + k} ${t} L ${rt - k} ${t} Q ${rt} ${t} ${rt} ${t + k} L ${rt} ${b - k} Q ${rt} ${b} ${rt - k} ${b} `
      + `L ${l + k} ${b} Q ${l} ${b} ${l} ${b - k} L ${l} ${t + k} Q ${l} ${t} ${l + k} ${t} Z`;
  }

  strokeRoundedRect(x: number, y: number, w: number, h: number, r: number, color: RGB, lineWidth: number): void {
    this.page.drawSvgPath(this.roundedPath(x, y, w, h, r), { x: 0, y: PAGE_H * MM, borderColor: color, borderWidth: lineWidth * MM });
  }

  fillRoundedRect(x: number, y: number, w: number, h: number, r: number, color: RGB): void {
    this.page.drawSvgPath(this.roundedPath(x, y, w, h, r), { x: 0, y: PAGE_H * MM, color });
  }

  wrapText(value: string, maxWidth: number, size: number, bold = false): string[] {
    return this.wrap(value, maxWidth, size, bold);
  }

  line(x1: number, y1: number, x2: number, y2: number, color: RGB, thickness: number): void {
    this.page.drawLine({
      start: { x: x1 * MM, y: (PAGE_H - y1) * MM },
      end: { x: x2 * MM, y: (PAGE_H - y2) * MM },
      color,
      thickness: thickness * MM,
    });
  }

  /** A grid table like jspdf-autotable's: dark header, wrapped descriptions. Returns the y below it. */
  table(startY: number, rows: string[][]): number {
    const head = ['Description', 'Qty', 'Unit price', 'Amount'];
    const widths = [CONTENT_W - 16 - 36 - 36, 16, 36, 36];
    const aligns: Array<TextOptions['align']> = ['left', 'center', 'right', 'right'];
    const pad = 3;
    const size = 9;
    const lineHeight = (size * 1.15) / MM;
    let y = startY;
    let row = 0;

    const drawRow = (cells: string[], header: boolean) => {
      const wrapped = cells.map((cell, i) => (i === 0 ? this.wrap(cell, widths[i] - 2 * pad, size, header) : [cell]));
      const height = Math.max(...wrapped.map((lines) => lines.length)) * lineHeight + 2 * pad;
      if (!header && y + height > TABLE_BOTTOM) {
        this.addPage();
        y = MARGIN;
        drawRow(head, true);
      }
      if (header) this.rect(MARGIN, y, CONTENT_W, height, { fill: INK });
      else if (row++ % 2 === 1) this.rect(MARGIN, y, CONTENT_W, height, { fill: ROW_ALT });
      let x = MARGIN;
      wrapped.forEach((lines, i) => {
        lines.forEach((text, n) => {
          const tx = aligns[i] === 'right' ? x + widths[i] - pad : aligns[i] === 'center' ? x + widths[i] / 2 : x + pad;
          const ty = y + pad + lineHeight * n + (size / MM) * 0.85;
          this.text(text, tx, ty, { size: header ? 8.5 : size, bold: header, color: header ? WHITE : INK, align: aligns[i] });
        });
        x += widths[i];
      });
      y += height;
    };

    drawRow(head, true);
    for (const row of rows) drawRow(row, false);
    return y;
  }

  private wrap(value: string, maxWidth: number, size: number, bold: boolean): string[] {
    const lines: string[] = [];
    let current = '';
    for (const word of winAnsi(value).split(/\s+/).filter(Boolean)) {
      const next = current ? `${current} ${word}` : word;
      if (current && this.width(next, size, bold) > maxWidth) {
        lines.push(current);
        current = word;
      } else {
        current = next;
      }
    }
    if (current) lines.push(current);
    return lines.length ? lines : [''];
  }
}

/** The standard fonts only encode WinAnsi; accents are folded and anything else dropped. */
function winAnsi(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/[^\x20-\x7e\xa0-\xff]/g, '');
}
