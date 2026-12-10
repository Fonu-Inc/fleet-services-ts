import "reflect-metadata";
import { describe, expect, it } from "vitest";
import { validate } from "class-validator";
import { plainToInstance } from "class-transformer";
import { UpdateTicketStatusDto } from "../../../apps/auth/src/dto/support.dto";
import { InMemorySupportTicketRepository } from "../../../apps/auth/src/contexts/support/infrastructure/persistence/in-memory-support-ticket.repository";
import { InMemorySupportMessageRepository } from "../../../apps/auth/src/contexts/support/infrastructure/persistence/in-memory-support-message.repository";
import { InMemorySupportTicketAttachmentRepository } from "../../../apps/auth/src/contexts/support/infrastructure/persistence/in-memory-support-ticket-attachment.repository";
import { CreateSupportTicketUseCase, InvalidTicketFieldError } from "../../../apps/auth/src/contexts/support/application/use-cases/create-support-ticket.use-case";
import { ListMySupportTicketsUseCase } from "../../../apps/auth/src/contexts/support/application/use-cases/list-my-support-tickets.use-case";
import { GetMySupportTicketUseCase } from "../../../apps/auth/src/contexts/support/application/use-cases/get-my-support-ticket.use-case";
import {
  CloseMySupportTicketUseCase,
  ReopenMySupportTicketUseCase,
  ReplyToMySupportTicketUseCase,
  TicketActionNotAllowedError,
} from "../../../apps/auth/src/contexts/support/application/use-cases/support-ticket-lifecycle.use-cases";
import { AddMyTicketAttachmentUseCase } from "../../../apps/auth/src/contexts/support/application/use-cases/add-my-ticket-attachment.use-case";
import { TicketAttachmentUploaderService } from "../../../apps/auth/src/contexts/support/application/services/ticket-attachment-uploader.service";
import {
  TicketAttachmentTooLargeError,
  TicketAttachmentTypeNotAllowedError,
  TicketAttachmentRejectedByScannerError,
  MAX_TICKET_ATTACHMENT_BYTES,
} from "../../../apps/auth/src/contexts/support/domain/support-ticket-attachment.errors";
import { SendSystemSupportMessageUseCase } from "../../../apps/auth/src/contexts/support/application/use-cases/send-system-support-message.use-case";
import {
  InvalidTicketStatusError,
  UpdateSystemSupportTicketStatusUseCase,
} from "../../../apps/auth/src/contexts/support/application/use-cases/update-system-support-ticket-status.use-case";
import { GetSystemSupportTicketUseCase } from "../../../apps/auth/src/contexts/support/application/use-cases/get-system-support-ticket.use-case";
import { SupportTicketAccess } from "../../../apps/auth/src/contexts/support/application/use-cases/staff-support-tickets.use-cases";
import { BackOfficeScope } from "../../../apps/auth/src/back-office-scope";
import { InMemorySupportPartnerAssignmentRepository } from "../../../apps/auth/src/support-partner-assignment.repository";
import type { ForbiddenError } from "../../../apps/auth/src/contexts/auth/session";

const TENANT = "tenant-a";
const OTHER_TENANT = "tenant-b";
const NO_INSTALLER_NOTICES = { notifyTicket: async () => undefined } as never;

function fakeAuth(tenantId: string, role = "OWNER_OPERATOR") {
  const user = { id: "user-1", email: "ops@tenant-a.com", role, tenantId, accountStatus: "active" };
  return {
    tokenService: { resolveAccessToken: () => ({ id: "user-1" }) } as never,
    userRepository: { findById: async () => user } as never,
  };
}

let ticketIdCounter = 0;

function harness(tenantId = TENANT) {
  const { tokenService, userRepository } = fakeAuth(tenantId);
  const tickets = new InMemorySupportTicketRepository();
  const messages = new InMemorySupportMessageRepository();
  const attachments = new InMemorySupportTicketAttachmentRepository();
  const idGenerator = { generate: () => `ticket-${++ticketIdCounter}` } as never;

  return {
    tickets,
    messages,
    attachments,
    create: new CreateSupportTicketUseCase(
      tokenService,
      userRepository,
      idGenerator,
      tickets,
      // Fleet is unreachable in this test, so no context is attached. That is
      // the honest outcome and must not stop the ticket being raised.
      { contextSnapshot: async () => null } as never,
    ),
    list: new ListMySupportTicketsUseCase(tokenService, userRepository, tickets),
    get: new GetMySupportTicketUseCase(tokenService, userRepository, tickets, messages, attachments),
    reply: new ReplyToMySupportTicketUseCase(tokenService, userRepository, tickets, messages),
    close: new CloseMySupportTicketUseCase(tokenService, userRepository, tickets),
    reopen: new ReopenMySupportTicketUseCase(tokenService, userRepository, tickets, messages),
  };
}

async function raise(kit: ReturnType<typeof harness>, overrides: Record<string, unknown> = {}) {
  const result = await kit.create.execute({
    accessToken: "token",
    subject: "GPS tracker offline on TRK-204",
    description: "Tracker has not reported since this morning",
    category: "device_tracking",
    ...overrides,
  });
  return result.ticket;
}

describe("Raising a ticket", () => {
  it("creates it as open, owned by the caller's tenant", async () => {
    const kit = harness();
    const ticket = await raise(kit);

    expect(ticket.status).toBe("open");
    expect(ticket.tenantId).toBe(TENANT);
    expect(ticket.createdBy).toBe("user-1");
  });

  it("defaults priority to medium rather than forcing a choice", async () => {
    const ticket = await raise(harness());
    expect(ticket.priority).toBe("medium");
  });

  it("refuses an unknown category", async () => {
    await expect(() => raise(harness(), { category: "not-a-real-category" })).rejects.toBeInstanceOf(
      InvalidTicketFieldError,
    );
  });

  it("requires a context id once a context type is given", async () => {
    // "GPS tracker offline" is not actionable without knowing which tracker.
    await expect(() => raise(harness(), { contextType: "device" })).rejects.toThrow("contextId is required");
  });

  it("accepts a context type with its id", async () => {
    const ticket = await raise(harness(), { contextType: "device", contextId: "dev-99" });
    expect(ticket.contextType).toBe("device");
    expect(ticket.contextId).toBe("dev-99");
  });

  it("refuses a blank subject", async () => {
    await expect(() => raise(harness(), { subject: "   " })).rejects.toBeInstanceOf(InvalidTicketFieldError);
  });

  it("refuses an unknown channel", async () => {
    await expect(() => raise(harness(), { channel: "not-a-real-channel" })).rejects.toBeInstanceOf(
      InvalidTicketFieldError,
    );
  });

  it("requires otherChannel once channel is other", async () => {
    await expect(() => raise(harness(), { channel: "other" })).rejects.toThrow("otherChannel is required");
  });

  it("accepts a channel with its label when channel is other", async () => {
    const ticket = await raise(harness(), { channel: "other", otherChannel: "Fuel card dispute" });
    expect(ticket.channel).toBe("other");
    expect(ticket.otherChannel).toBe("Fuel card dispute");
  });

  it("leaves otherChannel null for a non-other channel", async () => {
    const ticket = await raise(harness(), { channel: "billing", otherChannel: "ignored" });
    expect(ticket.channel).toBe("billing");
    expect(ticket.otherChannel).toBeNull();
  });

  it("rejects an other-channel label that exceeds the database limit", async () => {
    await expect(() => raise(harness(), { channel: "other", otherChannel: "x".repeat(256) }))
      .rejects.toThrow("255 characters or fewer");
  });

  it("stores the record id fleet resolved an IMEI to", async () => {
    const { tokenService, userRepository } = fakeAuth(TENANT);
    const fleet = { contextSnapshot: async () => ({ deviceId: "dev-42", imei: "359779090012346" }) } as never;
    const create = new CreateSupportTicketUseCase(
      tokenService, userRepository, { generate: () => "t-imei" } as never, new InMemorySupportTicketRepository(), fleet,
    );

    const { ticket } = await create.execute({
      accessToken: "token", subject: "Offline", description: "No fix", category: "device_tracking",
      contextType: "device", contextId: "359779090012346",
    });

    expect(ticket.contextId).toBe("dev-42");
    expect(ticket.contextSnapshot).toMatchObject({ imei: "359779090012346" });
  });

  it("keeps the given context id when fleet returns no record id", async () => {
    const { tokenService, userRepository } = fakeAuth(TENANT);
    const fleet = { contextSnapshot: async () => ({ registrationNumber: "LAG123XY" }) } as never;
    const create = new CreateSupportTicketUseCase(
      tokenService, userRepository, { generate: () => "t-plate" } as never, new InMemorySupportTicketRepository(), fleet,
    );

    const { ticket } = await create.execute({
      accessToken: "token", subject: "Offline", description: "No fix", category: "device_tracking",
      contextType: "vehicle", contextId: "veh-7",
    });

    expect(ticket.contextId).toBe("veh-7");
  });

  it("defaults channel to null when omitted", async () => {
    const ticket = await raise(harness());
    expect(ticket.channel).toBeNull();
  });
});

describe("Tenant isolation", () => {
  it("does not list another tenant's tickets", async () => {
    const owner = harness(TENANT);
    await raise(owner);

    const stranger = harness(OTHER_TENANT);
    stranger.tickets === owner.tickets; // same store, different actor tenant
    const result = await stranger.list.execute("token");
    expect(result.data.tickets).toHaveLength(0);
  });

  it("returns not-found rather than another tenant's ticket", async () => {
    const owner = harness(TENANT);
    const ticket = await raise(owner);

    const stranger = harness(OTHER_TENANT);
    await expect(stranger.get.execute("token", ticket.id)).rejects.toMatchObject({ status: 404 });
  });

  it("counts by status only over the caller's own tickets", async () => {
    const kit = harness(TENANT);
    await raise(kit);
    await raise(kit);

    const result = await kit.list.execute("token");
    expect(result.data.countsByStatus.open).toBe(2);
    expect(result.data.total).toBe(2);
  });
});

describe("Reading a ticket", () => {
  it("filters out internal staff-only messages", async () => {
    const kit = harness(TENANT);
    const ticket = await raise(kit);
    await kit.messages.save({
      id: "m1", ticketId: ticket.id, senderId: "staff-1", senderName: "Staff",
      senderRole: "SYSTEM_ADMIN", message: "internal note to self", isInternal: true, createdAt: new Date(),
    });
    await kit.messages.save({
      id: "m2", ticketId: ticket.id, senderId: "staff-1", senderName: "Staff",
      senderRole: "SYSTEM_ADMIN", message: "we are looking into it", isInternal: false, createdAt: new Date(),
    });

    const result = await kit.get.execute("token", ticket.id);
    expect(result.data.messages).toHaveLength(1);
    expect(result.data.messages[0]?.message).toBe("we are looking into it");
  });
});

describe("Replying to a ticket", () => {
  it("clears waiting_on_tenant back to in_progress", async () => {
    const kit = harness();
    const ticket = await raise(kit);
    ticket.status = "waiting_on_tenant";
    await kit.tickets.save(ticket);

    const result = await kit.reply.execute({ accessToken: "token", ticketId: ticket.id, message: "here is more detail" });

    // The ball is back with support, without staff having to notice and flip it.
    expect(result.ticketStatus).toBe("in_progress");
  });

  it("leaves a status other than waiting_on_tenant alone", async () => {
    const kit = harness();
    const ticket = await raise(kit); // open

    const result = await kit.reply.execute({ accessToken: "token", ticketId: ticket.id, message: "update" });
    expect(result.ticketStatus).toBe("open");
  });

  it("refuses a reply to a closed ticket", async () => {
    const kit = harness();
    const ticket = await raise(kit);
    ticket.status = "closed";
    await kit.tickets.save(ticket);

    await expect(() =>
      kit.reply.execute({ accessToken: "token", ticketId: ticket.id, message: "hello?" }),
    ).rejects.toBeInstanceOf(TicketActionNotAllowedError);
  });

  it("refuses an empty message", async () => {
    const kit = harness();
    const ticket = await raise(kit);
    await expect(() =>
      kit.reply.execute({ accessToken: "token", ticketId: ticket.id, message: "   " }),
    ).rejects.toBeInstanceOf(TicketActionNotAllowedError);
  });
});

describe("Closing and reopening", () => {
  it("only lets a resolved ticket be closed", async () => {
    const kit = harness();
    const ticket = await raise(kit);
    await expect(() => kit.close.execute({ accessToken: "token", ticketId: ticket.id })).rejects.toBeInstanceOf(
      TicketActionNotAllowedError,
    );
  });

  it("closes a resolved ticket", async () => {
    const kit = harness();
    const ticket = await raise(kit);
    ticket.status = "resolved";
    await kit.tickets.save(ticket);

    const result = await kit.close.execute({ accessToken: "token", ticketId: ticket.id });
    expect(result.ticket.status).toBe("closed");
    expect(result.ticket.closedAt).not.toBeNull();
  });

  it("requires a reason to reopen", async () => {
    const kit = harness();
    const ticket = await raise(kit);
    ticket.status = "resolved";
    await kit.tickets.save(ticket);

    await expect(() =>
      kit.reopen.execute({ accessToken: "token", ticketId: ticket.id, reason: "" }),
    ).rejects.toBeInstanceOf(TicketActionNotAllowedError);
  });

  it("reopens to open, with the reason on the thread", async () => {
    const kit = harness();
    const ticket = await raise(kit);
    ticket.status = "resolved";
    ticket.resolvedAt = new Date();
    await kit.tickets.save(ticket);

    const result = await kit.reopen.execute({
      accessToken: "token", ticketId: ticket.id, reason: "tracker went dark again",
    });
    expect(result.ticket.status).toBe("open");
    expect(result.ticket.resolvedAt).toBeNull();

    const messages = await kit.messages.findByTicketId(ticket.id);
    expect(messages[0]?.message).toContain("tracker went dark again");
  });

  it("drops the escalation party on reopen", async () => {
    const kit = harness();
    const ticket = await raise(kit);
    Object.assign(ticket, {
      status: "resolved", resolvedAt: new Date(), escalatedTo: "fonu_connectivity",
      escalatedReferenceId: "FONU-1", escalationNotes: "SIM", escalatedAt: new Date(), escalatedBy: "staff-1",
    });
    await kit.tickets.save(ticket);

    const { ticket: reopened } = await kit.reopen.execute({ accessToken: "token", ticketId: ticket.id, reason: "again" });

    expect(reopened).toMatchObject({ escalatedTo: null, escalatedReferenceId: null, escalationNotes: null, escalatedBy: "staff-1" });
  });

  it("refuses to reopen a ticket that is not resolved", async () => {
    const kit = harness();
    const ticket = await raise(kit); // open
    await expect(() =>
      kit.reopen.execute({ accessToken: "token", ticketId: ticket.id, reason: "still broken" }),
    ).rejects.toBeInstanceOf(TicketActionNotAllowedError);
  });
});

describe("Attachment limits", () => {
  function attachmentHarness(
    scannerVerdict: { scanned: boolean; clean: boolean; reason?: string },
    options: { scanRequired?: boolean } = {},
  ) {
    const attachments = new InMemorySupportTicketAttachmentRepository();
    const puts: Array<{ key: string }> = [];
    const storageQuota = { assertRoomFor: async () => {}, record: async () => {} } as never;
    const scanner = { scan: async () => scannerVerdict } as never;
    const storage = {
      putObject: async (input: { key: string }) => {
        puts.push(input);
      },
    } as never;
    const config = {
      fleet: { documentScanRequired: options.scanRequired ?? false },
    } as never;
    const uploader = new TicketAttachmentUploaderService(
      storage, storageQuota, scanner, attachments, { generate: () => "att-1" } as never, config,
    );
    return { attachments, uploader, puts };
  }

  it("refuses a file over the cap", async () => {
    const { uploader } = attachmentHarness({ scanned: true, clean: true });
    await expect(() =>
      uploader.upload({
        tenantId: TENANT, ticketId: "t1", messageId: null, uploadedBy: "u1",
        files: [{ filename: "big.pdf", contentType: "application/pdf", buffer: Buffer.alloc(MAX_TICKET_ATTACHMENT_BYTES + 1) }],
      }),
    ).rejects.toBeInstanceOf(TicketAttachmentTooLargeError);
  });

  it("refuses a type that is not on the accepted list", async () => {
    const { uploader } = attachmentHarness({ scanned: true, clean: true });
    await expect(() =>
      uploader.upload({
        tenantId: TENANT, ticketId: "t1", messageId: null, uploadedBy: "u1",
        files: [{ filename: "script.exe", contentType: "application/x-msdownload", buffer: Buffer.from("x") }],
      }),
    ).rejects.toBeInstanceOf(TicketAttachmentTypeNotAllowedError);
  });

  it("refuses a file the scanner flags", async () => {
    const { uploader } = attachmentHarness({ scanned: true, clean: false, reason: "signature match: eicar" });
    await expect(() =>
      uploader.upload({
        tenantId: TENANT, ticketId: "t1", messageId: null, uploadedBy: "u1",
        files: [{ filename: "doc.pdf", contentType: "application/pdf", buffer: Buffer.from("x") }],
      }),
    ).rejects.toBeInstanceOf(TicketAttachmentRejectedByScannerError);
  });

  it("refuses an unscanned file when scanning is required", async () => {
    // scanned: false is what the default UnscannedTicketFileScanner always
    // reports. With scanning required, a file nobody examined must not be
    // treated as clean.
    const { uploader } = attachmentHarness({ scanned: false, clean: false }, { scanRequired: true });
    await expect(() =>
      uploader.upload({
        tenantId: TENANT, ticketId: "t1", messageId: null, uploadedBy: "u1",
        files: [{ filename: "doc.pdf", contentType: "application/pdf", buffer: Buffer.from("x") }],
      }),
    ).rejects.toBeInstanceOf(TicketAttachmentRejectedByScannerError);
  });

  it("accepts an unscanned file when scanning is not required", async () => {
    const { uploader } = attachmentHarness({ scanned: false, clean: false }, { scanRequired: false });
    const saved = await uploader.upload({
      tenantId: TENANT, ticketId: "t1", messageId: null, uploadedBy: "u1",
      files: [{ filename: "doc.pdf", contentType: "application/pdf", buffer: Buffer.from("x") }],
    });
    expect(saved).toHaveLength(1);
  });

  it("never puts the client-supplied filename into the storage key", async () => {
    const { uploader, puts } = attachmentHarness({ scanned: true, clean: true });
    await uploader.upload({
      tenantId: TENANT, ticketId: "t1", messageId: null, uploadedBy: "u1",
      files: [{ filename: "../../../etc/passwd", contentType: "image/jpeg", buffer: Buffer.from("x") }],
    });

    // The id alone addresses the object; nothing attacker-controlled reaches
    // the storage path.
    expect(puts[0]?.key).toBe(`auth/support-tickets/${TENANT}/t1/att-1`);
    expect(puts[0]?.key).not.toContain("..");
  });

  it("keeps only the basename of a path-shaped filename", async () => {
    const { uploader, attachments } = attachmentHarness({ scanned: true, clean: true });
    await uploader.upload({
      tenantId: TENANT, ticketId: "t1", messageId: null, uploadedBy: "u1",
      files: [{ filename: "../../etc/passwd", contentType: "image/jpeg", buffer: Buffer.from("x") }],
    });

    const stored = (await attachments.findByTicketId("t1"))[0];
    expect(stored?.filename).not.toContain("/");
    expect(stored?.filename).toBe("passwd");
  });

  it("collapses a bare .. in a name with no path separators", async () => {
    const { uploader, attachments } = attachmentHarness({ scanned: true, clean: true });
    await uploader.upload({
      tenantId: TENANT, ticketId: "t2", messageId: null, uploadedBy: "u1",
      files: [{ filename: "report..pdf", contentType: "application/pdf", buffer: Buffer.from("x") }],
    });

    const stored = (await attachments.findByTicketId("t2"))[0];
    expect(stored?.filename).toBe("report.pdf");
  });

  it("stores an accepted file and records it against the ticket", async () => {
    const { uploader, attachments } = attachmentHarness({ scanned: true, clean: true });
    const saved = await uploader.upload({
      tenantId: TENANT, ticketId: "t1", messageId: null, uploadedBy: "u1",
      files: [{ filename: "photo.jpg", contentType: "image/jpeg", buffer: Buffer.from("x") }],
    });

    expect(saved).toHaveLength(1);
    expect((await attachments.findByTicketId("t1"))[0]?.filename).toBe("photo.jpg");
  });
});

describe("Ownership check on attaching a file", () => {
  it("refuses to attach to a ticket that belongs to another tenant", async () => {
    const owner = harness(TENANT);
    const ticket = await raise(owner);

    const { tokenService, userRepository } = fakeAuth(OTHER_TENANT);
    const uploader = {
      upload: async () => {
        throw new Error("must not be called");
      },
    } as never;
    const useCase = new AddMyTicketAttachmentUseCase(
      tokenService, userRepository, owner.tickets, owner.messages, uploader,
    );

    await expect(
      useCase.execute({ accessToken: "token", ticketId: ticket.id, files: [] }),
    ).rejects.toMatchObject({ status: 404 });
  });
});

describe("Notifying the tenant of platform-side changes", () => {
  function adminFakeAuth() {
    const staff = { id: "staff-1", email: "staff@truckmoov.com", role: "SYSTEM_ADMIN", tenantId: "system", accountStatus: "active" };
    return {
      tokenService: { resolveAccessToken: () => ({ id: "staff-1", tenantId: "system", role: "SYSTEM_ADMIN" }) } as never,
      userRepository: { findById: async () => staff } as never,
    };
  }

  it("notifies the tenant when support sends a non-internal reply", async () => {
    const kit = harness(TENANT);
    const ticket = await raise(kit);
    const { tokenService, userRepository } = adminFakeAuth();
    const notified: Array<{ tenantId: string; ticketId: string }> = [];
    const notifier = {
      notifyReplied: async (tenantId: string, ticketId: string) => {
        notified.push({ tenantId, ticketId });
      },
    } as never;

    const useCase = new SendSystemSupportMessageUseCase(tokenService, userRepository, kit.tickets, kit.messages, notifier, NO_INSTALLER_NOTICES);
    await useCase.execute("token", ticket.id, "we are on it", false);

    expect(notified).toEqual([{ tenantId: TENANT, ticketId: ticket.id }]);
  });

  it("does not notify the tenant of an internal note", async () => {
    const kit = harness(TENANT);
    const ticket = await raise(kit);
    const { tokenService, userRepository } = adminFakeAuth();
    const notified: unknown[] = [];
    const notifier = { notifyReplied: async () => notified.push(1) } as never;

    const useCase = new SendSystemSupportMessageUseCase(tokenService, userRepository, kit.tickets, kit.messages, notifier, NO_INSTALLER_NOTICES);
    // An internal note must not leak that a note exists, or its content, to the tenant.
    await useCase.execute("token", ticket.id, "checking with the SIM vendor", true);

    expect(notified).toHaveLength(0);
  });

  it("notifies the tenant on a status change", async () => {
    const kit = harness(TENANT);
    const ticket = await raise(kit);
    const { tokenService, userRepository } = adminFakeAuth();
    const notified: Array<{ tenantId: string; ticketId: string; status: string }> = [];
    const notifier = {
      notifyStatusChanged: async (tenantId: string, ticketId: string, status: string) => {
        notified.push({ tenantId, ticketId, status });
      },
    } as never;

    const useCase = new UpdateSystemSupportTicketStatusUseCase(tokenService, userRepository, kit.tickets, notifier, NO_INSTALLER_NOTICES);
    await useCase.execute("token", ticket.id, "resolved");

    expect(notified).toEqual([{ tenantId: TENANT, ticketId: ticket.id, status: "resolved" }]);
  });

  function statusUseCase(kit: ReturnType<typeof harness>) {
    const { tokenService, userRepository } = adminFakeAuth();
    const notifier = { notifyStatusChanged: async () => undefined } as never;
    return new UpdateSystemSupportTicketStatusUseCase(tokenService, userRepository, kit.tickets, notifier, NO_INSTALLER_NOTICES);
  }

  it("refuses escalated on the status route, which cannot record the party", async () => {
    const kit = harness(TENANT);
    const ticket = await raise(kit);

    await expect(statusUseCase(kit).execute("token", ticket.id, "escalated")).rejects.toThrow(InvalidTicketStatusError);
    expect((await kit.tickets.findById(ticket.id))?.status).toBe("open");
  });

  it("rejects escalated at the request body, pointing at the escalate route", async () => {
    const errors = await validate(plainToInstance(UpdateTicketStatusDto, { status: "escalated" }));
    expect(errors[0]?.constraints?.isIn).toContain("/escalate");
    expect(await validate(plainToInstance(UpdateTicketStatusDto, { status: "resolved" }))).toHaveLength(0);
  });

  it("drops the escalation party once the ticket leaves escalated", async () => {
    const kit = harness(TENANT);
    const ticket = await raise(kit);
    Object.assign(ticket, { status: "escalated", escalatedTo: "vendor_installer", escalatedReferenceId: "V-9", escalationNotes: "n" });
    await kit.tickets.save(ticket);

    await statusUseCase(kit).execute("token", ticket.id, "in_progress");

    expect(await kit.tickets.findById(ticket.id)).toMatchObject({
      status: "in_progress", escalatedTo: null, escalatedReferenceId: null, escalationNotes: null,
    });
  });
});

describe("The support desk's ticket detail", () => {
  it("carries the ticket's attachments, as the tenant detail does", async () => {
    const kit = harness(TENANT);
    const ticket = await raise(kit);
    await kit.attachments.save({
      id: "att-1", ticketId: ticket.id, tenantId: TENANT, messageId: null, key: "k", filename: "photo.png",
      contentType: "image/png", sizeBytes: 10, uploadedBy: "user-1", createdAt: new Date("2026-09-01T00:00:00.000Z"),
    });
    const staff = { id: "staff-1", email: "s@truckmoov.com", role: "SYSTEM_ADMIN", tenantId: "system", accountStatus: "active" };
    const tokens = { resolveAccessToken: () => ({ id: "staff-1" }) } as never;
    const users = { findById: async () => staff } as never;
    const get = new GetSystemSupportTicketUseCase(
      tokens,
      users,
      kit.tickets,
      kit.messages,
      { describe: async () => new Map() } as never,
      kit.attachments,
      new SupportTicketAccess(tokens, users, new BackOfficeScope(new InMemorySupportPartnerAssignmentRepository())),
    );

    const { data } = await get.execute("token", ticket.id);

    expect(data.attachments).toEqual([
      expect.objectContaining({ id: "att-1", filename: "photo.png", createdAt: "2026-09-01T00:00:00.000Z" }),
    ]);
  });
});
