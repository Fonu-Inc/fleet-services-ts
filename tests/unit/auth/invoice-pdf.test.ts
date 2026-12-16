import { describe, expect, it, vi } from "vitest";
import { PDFDocument } from "pdf-lib";
import type { SendMailOptions } from "@shared/mailer";
import type { InvoiceWithLines, StoredInvoiceLine } from "@auth/onboarding/domain/invoice.repository";
import {
  invoicePdfAttachment,
  renderInvoicePdf,
} from "@auth/onboarding/infrastructure/documents/pdf-invoice.renderer";
import { MailerInvoiceNotifier } from "@auth/onboarding/infrastructure/notifications/mailer-invoice.notifier";
import { SubscriptionNoticeService } from "../../../apps/auth/src/subscription-notice.service";

function line(overrides: Partial<StoredInvoiceLine> = {}): StoredInvoiceLine {
  return {
    id: "line-1",
    invoiceId: "inv-1",
    position: 1,
    kind: "plan",
    planCode: "standard",
    name: "FleetPro Standard",
    description: null,
    quantity: 10,
    unitPriceKobo: 12_000_000,
    validityDays: 365,
    components: null,
    isRenewal: false,
    ...overrides,
  };
}

function invoice(overrides: Partial<InvoiceWithLines> = {}): InvoiceWithLines {
  return {
    id: "inv-1",
    number: "INV-2026-0042",
    prefix: "INV",
    year: 2026,
    sequence: 42,
    quotationId: "q-1",
    applicationId: "app-1",
    tenantId: "t-1",
    customerName: "Adébáyọ̀ Haulage Ltd",
    customerType: "enterprise",
    billingEmail: "billing@adebayo.ng",
    status: "paid",
    issueDate: "2026-12-12",
    dueDate: "2026-12-26",
    subtotalKobo: 120_000_000,
    discountKobo: 0,
    taxRateBp: 750,
    taxKobo: 9_000_000,
    totalKobo: 129_000_000,
    amountPaidKobo: 129_000_000,
    emailedAt: null,
    createdAt: new Date("2026-12-12T09:00:00Z"),
    updatedAt: new Date("2026-12-12T09:00:00Z"),
    lines: [line()],
    ...overrides,
  };
}

describe("invoice PDF", () => {
  it("renders a one-page PDF that stays well under the email attachment limit", async () => {
    const bytes = await renderInvoicePdf({ invoice: invoice(), today: "2026-12-12" });

    expect(bytes.subarray(0, 5).toString()).toBe("%PDF-");
    const pdf = await PDFDocument.load(bytes);
    expect(pdf.getPageCount()).toBe(1);
    expect(pdf.getTitle()).toBe("Invoice INV-2026-0042");
    expect(bytes.length).toBeLessThan(50_000);
  });

  it("continues the line table on a new page when it runs long", async () => {
    const lines = Array.from({ length: 60 }, (_, i) => line({ id: `l-${i}`, position: i, kind: "installation", name: `Line ${i}` }));
    const pdf = await PDFDocument.load(await renderInvoicePdf({ invoice: invoice({ lines }), today: "2026-12-12" }));

    expect(pdf.getPageCount()).toBeGreaterThan(1);
  });

  it("names the attachment after the invoice number", async () => {
    const attachment = await invoicePdfAttachment({ invoice: invoice(), today: "2026-12-12" });

    expect(attachment.filename).toBe("Invoice-INV-2026-0042.pdf");
    expect(attachment.contentType).toBe("application/pdf");
    expect(Buffer.from(attachment.contentBase64, "base64").subarray(0, 5).toString()).toBe("%PDF-");
  });
});

describe("payment emails carry the invoice PDF", () => {
  it("attaches it to the onboarding invoice email", async () => {
    const send = vi.fn(async (_options: SendMailOptions) => {});
    const notifier = new MailerInvoiceNotifier({ send } as never);

    await notifier.sendInvoice({
      email: "billing@adebayo.ng",
      customerName: "Adebayo",
      invoiceNumber: "INV-2026-0042",
      issueDate: "2026-12-12",
      dueDate: "2026-12-26",
      totalNgn: 1_290_000,
      amountPaidNgn: 1_290_000,
      outstandingNgn: 0,
      invoice: invoice(),
    });

    expect(send.mock.calls[0][0].attachments).toEqual([
      expect.objectContaining({ filename: "Invoice-INV-2026-0042.pdf", contentType: "application/pdf" }),
    ]);
  });

  it("sends the invoice email without an attachment when there is no invoice", async () => {
    const send = vi.fn(async (_options: SendMailOptions) => {});
    await new MailerInvoiceNotifier({ send } as never).sendInvoice({
      email: "a@b.ng", customerName: "A", invoiceNumber: "INV-1", issueDate: "2026-12-12", dueDate: "2026-12-26",
      totalNgn: 1, amountPaidNgn: 1, outstandingNgn: 0,
    });

    expect(send.mock.calls[0][0].attachments).toBeUndefined();
  });

  it("attaches it to the renewal licence receipt", async () => {
    const send = vi.fn(async (_options: SendMailOptions) => {});
    const notices = {
      contactsFor: vi.fn(async () => ({ emails: ["ops@adebayo.ng"], customerName: "Adebayo" })),
      claim: vi.fn(async () => ({ id: "n1" })),
      markSent: vi.fn(),
      markFailed: vi.fn(),
    };
    const service = new SubscriptionNoticeService(
      notices as never, {} as never, { send } as never, { app: { tenantAppUrl: "https://app.test" } } as never, {} as never, {} as never,
    );
    const renewal = invoice({ lines: [line({ isRenewal: true })] });

    await expect(
      service.licenceReceipt({
        tenantId: "t-1", renewal: true, amountKobo: 129_000_000, reference: "ref-1", paidOn: "2026-12-12",
        planName: "FleetPro Standard", deviceCount: 10, periodStart: "2027-01-01", periodEnd: "2027-12-31",
        invoice: renewal, renewedPeriodEnd: "2026-12-31",
      }),
    ).resolves.toBe("sent");

    expect(send.mock.calls[0][0].attachments).toEqual([
      expect.objectContaining({ filename: "Invoice-INV-2026-0042.pdf", contentType: "application/pdf" }),
    ]);
  });

  it("attaches the purchase invoice to the first activation receipt", async () => {
    const send = vi.fn(async (_options: SendMailOptions) => {});
    const notices = {
      contactsFor: vi.fn(async () => ({ emails: ["ops@adebayo.ng"], customerName: "Adebayo" })),
      claim: vi.fn(async () => ({ id: "n1" })),
      markSent: vi.fn(),
      markFailed: vi.fn(),
    };
    const payments = {
      findPaidForApplication: vi.fn(async () => ({
        amountKobo: 9_200_000, reference: "ref-1", paidAt: new Date("2026-12-12T10:00:00Z"), updatedAt: new Date(), invoiceId: "inv-1",
      })),
    };
    const plans = { findByCode: vi.fn(async () => ({ name: "FleetPro Standard" })) };
    const invoices = { findById: vi.fn(async () => invoice()), findLatestPaidPlanInvoice: vi.fn(async () => null) };
    const service = new SubscriptionNoticeService(
      notices as never, {} as never, { send } as never, { app: { tenantAppUrl: "https://app.test" } } as never,
      payments as never, plans as never, undefined, invoices as never,
    );

    await service.licenceActivated({
      tenantId: "t-1", applicationId: "app-1", planCode: "standard", deviceCount: 1, periodStart: "2026-12-12", periodEnd: "2027-12-12",
    });

    expect(invoices.findById).toHaveBeenCalledWith("inv-1");
    expect(send.mock.calls[0][0].attachments).toEqual([
      expect.objectContaining({ filename: "Invoice-INV-2026-0042.pdf", contentType: "application/pdf" }),
    ]);
  });

  it("attaches the licence invoice when the application's other paid payment has none", async () => {
    const send = vi.fn(async (_options: SendMailOptions) => {});
    const notices = {
      contactsFor: vi.fn(async () => ({ emails: ["ops@adebayo.ng"], customerName: "Adebayo" })),
      claim: vi.fn(async () => ({ id: "n1" })),
      markSent: vi.fn(),
      markFailed: vi.fn(),
    };
    const payments = {
      findPaidForApplication: vi.fn(async () => ({
        status: "paid", amountKobo: 5_000_000, reference: "DEV-1", paidAt: new Date("2026-12-01T10:00:00Z"), updatedAt: new Date(), invoiceId: null,
      })),
      findByInvoiceId: vi.fn(async () => [
        { status: "paid", amountKobo: 14_000_000, reference: "LIC-1", paidAt: new Date("2026-12-16T22:00:00Z"), updatedAt: new Date(), invoiceId: "inv-lic" },
      ]),
    };
    const plans = { findByCode: vi.fn(async () => ({ name: "FleetPro Standard" })) };
    const invoices = { findById: vi.fn(async () => null), findLatestPaidPlanInvoice: vi.fn(async () => invoice({ id: "inv-lic" })) };
    const service = new SubscriptionNoticeService(
      notices as never, {} as never, { send } as never, { app: { tenantAppUrl: "https://app.test" } } as never,
      payments as never, plans as never, undefined, invoices as never,
    );

    await service.licenceActivated({
      tenantId: "t-1", applicationId: "app-1", planCode: "standard", deviceCount: 1, periodStart: "2026-12-16", periodEnd: "2027-12-16",
    });

    expect(payments.findByInvoiceId).toHaveBeenCalledWith("inv-lic");
    expect(JSON.stringify(send.mock.calls[0][0])).toContain("LIC-1");
    expect(send.mock.calls[0][0].attachments).toEqual([
      expect.objectContaining({ filename: "Invoice-INV-2026-0042.pdf", contentType: "application/pdf" }),
    ]);
  });
});
