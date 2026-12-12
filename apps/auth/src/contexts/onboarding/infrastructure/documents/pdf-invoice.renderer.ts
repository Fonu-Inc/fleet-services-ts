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

// Mirrors the web app's jsPDF invoice (apps/main/src/lib/receiptPdf.ts), laid out in millimetres.
const MM = 72 / 25.4;
const PAGE_W = 210;
const PAGE_H = 297;
const MARGIN = 15;
const RIGHT = PAGE_W - MARGIN;
const TABLE_BOTTOM = PAGE_H - 32;

const YELLOW = rgb(1, 204 / 255, 0);
const DARK = rgb(20 / 255, 20 / 255, 20 / 255);
const MUTED = rgb(120 / 255, 120 / 255, 120 / 255);
const GREEN = rgb(34 / 255, 197 / 255, 94 / 255);
const GRID = rgb(200 / 255, 200 / 255, 200 / 255);
const DIVIDER = rgb(220 / 255, 220 / 255, 220 / 255);
const FOOTER_LINE = rgb(230 / 255, 230 / 255, 230 / 255);
const WHITE = rgb(1, 1, 1);

const STATUS_LABEL: Record<InvoiceStatus, string> = {
  draft: 'Draft',
  issued: 'Pending',
  partially_paid: 'Partially Paid',
  paid: 'Paid',
  overdue: 'Overdue',
  cancelled: 'Cancelled',
};

const amount = new Intl.NumberFormat('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
// The standard fonts have no naira glyph, so amounts carry the currency code, as on the web.
const ngn = (kobo: number) => `NGN ${amount.format(koboToNgn(kobo))}`;
const longDate = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const formatLongDate = (date: string) => longDate.format(new Date(`${date}T00:00:00Z`));
const generated = new Intl.DateTimeFormat('en-NG', { dateStyle: 'short', timeStyle: 'medium', timeZone: 'Africa/Lagos' });

export type InvoicePdfInput = {
  invoice: InvoiceWithLines;
  /** Lagos date the status is judged on. */
  today: string;
  /** End of the licence a renewal invoice extends, as the web invoice view gets it. */
  periodEnd?: string | null;
  generatedAt?: Date;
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

  canvas.rect(0, 0, PAGE_W, 28, { fill: YELLOW });
  canvas.text('FleetPro', MARGIN, 14, { size: 18, bold: true });
  canvas.text('Powered by MTN Nigeria', MARGIN, 20, { size: 9 });
  canvas.text('INVOICE', RIGHT, 16, { size: 20, bold: true, align: 'right' });
  canvas.text(`#${invoice.number}`, RIGHT, 22, { size: 9, align: 'right' });

  const stamp = STATUS_LABEL[effectiveInvoiceStatus(invoice, input.today)].toUpperCase();
  const stampWidth = Math.max(38, canvas.width(stamp, 14, true) + 6);
  canvas.roundedRect(RIGHT - stampWidth, 36, stampWidth, 12, 2, GREEN, 1.2);
  canvas.text(stamp, RIGHT - stampWidth / 2, 44, { size: 14, bold: true, color: GREEN, align: 'center' });

  const plan = planFactsOf(invoice.lines);
  const isRenewal = invoice.lines.some((line) => line.isRenewal);
  const period = billingPeriodLabel(invoice, { isRenewal, periodEnd: input.periodEnd ?? null, plan });
  const y = 42;
  canvas.text('BILLED TO', MARGIN, y, { size: 9, bold: true, color: MUTED });
  const metaX = RIGHT - 70;
  const billToWidth = metaX - MARGIN - 4;
  canvas.text(canvas.fit(invoice.customerName, 11, billToWidth, true), MARGIN, y + 6, { size: 11, bold: true });
  canvas.text(canvas.fit(invoice.billingEmail, 9, billToWidth), MARGIN, y + 11, { size: 9 });
  const planLine = [plan?.name && `${plan.name} Plan`, period].filter(Boolean).join(' · ');
  canvas.text(canvas.fit(planLine, 9, billToWidth), MARGIN, y + 16, { size: 9, color: MUTED });

  let metaY = y + 14;
  for (const [label, value] of [
    ['Issue date', formatLongDate(invoice.issueDate)],
    ['Due date', formatLongDate(invoice.dueDate)],
  ]) {
    canvas.text(label, metaX, metaY, { size: 8, color: MUTED });
    canvas.text(value, RIGHT, metaY, { size: 9, bold: true, align: 'right' });
    metaY += 5;
  }

  let ty = canvas.table(
    Math.max(y + 24, metaY + 4),
    invoice.lines.map((line) => [
      line.name,
      String(line.quantity),
      ngn(line.unitPriceKobo),
      ngn(line.quantity * line.unitPriceKobo),
    ]),
  ) + 8;

  if (ty + 50 > TABLE_BOTTOM) {
    canvas.addPage();
    ty = MARGIN + 8;
  }
  const totalsX = RIGHT - 70;
  const totalsRow = (label: string, value: string, bold = false) => {
    canvas.text(label, totalsX, ty, { size: 9, color: MUTED });
    canvas.text(value, RIGHT, ty, { size: bold ? 12 : 9, bold, align: 'right' });
    ty += bold ? 8 : 6;
  };
  totalsRow('Subtotal', ngn(invoice.subtotalKobo));
  if (invoice.discountKobo) totalsRow('Discount', `-${ngn(invoice.discountKobo)}`);
  if (invoice.taxKobo) totalsRow(`Tax (VAT ${(invoice.taxRateBp / 100).toFixed(1)}%)`, ngn(invoice.taxKobo));
  canvas.line(totalsX, ty - 2, RIGHT, ty - 2, DIVIDER, 0.2);
  ty += 2;
  totalsRow('TOTAL', ngn(invoice.totalKobo), true);
  totalsRow('Paid', ngn(invoice.amountPaidKobo));
  totalsRow('Outstanding', ngn(outstandingKobo(invoice)));

  const generatedAt = generated.format(input.generatedAt ?? new Date());
  for (const page of canvas.pages) {
    const footerY = PAGE_H - 20;
    canvas.on(page).line(MARGIN, footerY - 6, RIGHT, footerY - 6, FOOTER_LINE, 0.2);
    canvas.text('Thank you for your business. This invoice is electronically generated and is valid without signature.', MARGIN, footerY, { size: 8, color: MUTED });
    canvas.text(`Generated ${generatedAt}`, RIGHT, footerY, { size: 8, color: MUTED, align: 'right' });
  }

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
      color: options.color ?? DARK,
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

  roundedRect(x: number, y: number, w: number, h: number, r: number, color: RGB, lineWidth: number): void {
    const [l, t, rt, b] = [x * MM, y * MM, (x + w) * MM, (y + h) * MM];
    const k = r * MM;
    const path = `M ${l + k} ${t} L ${rt - k} ${t} Q ${rt} ${t} ${rt} ${t + k} L ${rt} ${b - k} Q ${rt} ${b} ${rt - k} ${b} `
      + `L ${l + k} ${b} Q ${l} ${b} ${l} ${b - k} L ${l} ${t + k} Q ${l} ${t} ${l + k} ${t} Z`;
    this.page.drawSvgPath(path, { x: 0, y: PAGE_H * MM, borderColor: color, borderWidth: lineWidth * MM });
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
    const head = ['Description', 'Qty', 'Unit Price', 'Amount'];
    const widths = [PAGE_W - 2 * MARGIN - 18 - 35 - 35, 18, 35, 35];
    const aligns: Array<TextOptions['align']> = ['left', 'center', 'right', 'right'];
    const pad = 1.76;
    const size = 9;
    const lineHeight = (size * 1.15) / MM;
    let y = startY;

    const drawRow = (cells: string[], header: boolean) => {
      const wrapped = cells.map((cell, i) => (i === 0 ? this.wrap(cell, widths[i] - 2 * pad, size, header) : [cell]));
      const height = Math.max(...wrapped.map((lines) => lines.length)) * lineHeight + 2 * pad;
      if (!header && y + height > TABLE_BOTTOM) {
        this.addPage();
        y = MARGIN;
        drawRow(head, true);
      }
      let x = MARGIN;
      wrapped.forEach((lines, i) => {
        this.rect(x, y, widths[i], height, header ? { fill: DARK, border: DARK } : { border: GRID });
        lines.forEach((text, n) => {
          const tx = aligns[i] === 'right' ? x + widths[i] - pad : aligns[i] === 'center' ? x + widths[i] / 2 : x + pad;
          const ty = y + pad + lineHeight * n + (size / MM) * 0.85;
          this.text(text, tx, ty, { size, bold: header, color: header ? WHITE : DARK, align: header && i === 0 ? 'left' : aligns[i] });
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
