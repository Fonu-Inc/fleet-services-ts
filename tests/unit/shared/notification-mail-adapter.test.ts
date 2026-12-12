import { describe, expect, it, vi } from "vitest";
import { notificationSignature, type EventEnvelope } from "@shared/eventbus";
import { MAX_ATTACHMENT_BYTES, MailerService, NotificationMailAdapter } from "@shared/mailer";

function harness() {
  const publish = vi.fn(async (_subject: string, _envelope: EventEnvelope, _options?: { requireAck: boolean }) => {});
  const bus = { publish, subscribe: vi.fn(), isReady: vi.fn(async () => true) };
  return { publish, mailer: new MailerService(new NotificationMailAdapter(bus as never, "test-secret")) };
}

describe("NotificationMailAdapter", () => {
  it("publishes a signed system email with the subject, HTML body and kind, and waits for the ack", async () => {
    const { publish, mailer } = harness();

    await mailer.send({ to: "ada@acme.test", subject: "Reset your password", template: "<p>Hi {{name}}</p>", variables: { name: "Ada" }, kind: "password_reset" });

    expect(publish).toHaveBeenCalledTimes(1);
    const [subject, envelope, options] = publish.mock.calls[0];
    expect(subject).toBe("tm.system.notification.send");
    expect(options).toEqual({ requireAck: true });
    expect(envelope).toMatchObject({
      type: "notification.send",
      version: 1,
      tenant_id: "system",
      data: {
        recipient: "ada@acme.test",
        channel: "email",
        content: "Reset your password\n\n<p>Hi Ada</p>",
        content_type: "html",
        withhold_body: true,
        notification_type: "password_reset",
      },
    });
    expect(envelope.sig).toBe(notificationSignature("test-secret", envelope));
  });

  it("logs an untagged send as email", async () => {
    const { publish, mailer } = harness();

    await mailer.send({ to: "ada@acme.test", subject: "Hello", template: "<p>Hi</p>" });

    expect((publish.mock.calls[0][1].data as { notification_type: string }).notification_type).toBe("email");
  });

  it("throws when the publish is not acked, like a failed SMTP send", async () => {
    const { publish, mailer } = harness();
    publish.mockRejectedValueOnce(new Error("NATS is not reachable"));

    await expect(mailer.send({ to: "ada@acme.test", subject: "Hello", template: "<p>Hi</p>" })).rejects.toThrow("NATS is not reachable");
  });

  it("puts attachments in the signed event", async () => {
    const { publish, mailer } = harness();
    const pdf = Buffer.from("%PDF-1.4").toString("base64");

    await mailer.send({
      to: "ada@acme.test",
      subject: "Your invoice",
      template: "<p>Paid</p>",
      attachments: [{ filename: "Invoice-INV-1.pdf", contentType: "application/pdf", contentBase64: pdf }],
    });

    const envelope = publish.mock.calls[0][1];
    expect((envelope.data as { attachments: unknown }).attachments).toEqual([
      { filename: "Invoice-INV-1.pdf", content_type: "application/pdf", content_base64: pdf },
    ]);
    expect(envelope.sig).toBe(notificationSignature("test-secret", envelope));
  });

  it("leaves attachments out when there are none", async () => {
    const { publish, mailer } = harness();

    await mailer.send({ to: "ada@acme.test", subject: "Hello", template: "<p>Hi</p>" });

    expect(publish.mock.calls[0][1].data).not.toHaveProperty("attachments");
  });

  it("signs a caller dedupe key into the event and leaves it out when absent", async () => {
    const { publish, mailer } = harness();

    await mailer.send({ to: "ada@acme.test", subject: "S", template: "B", dedupeKey: "kind:ref:ada@acme.test" });
    await mailer.send({ to: "ada@acme.test", subject: "S", template: "B" });

    const [withKey, without] = publish.mock.calls.map((call) => call[1]);
    expect((withKey.data as { dedupe_key: string }).dedupe_key).toBe("kind:ref:ada@acme.test");
    expect(withKey.sig).toBe(notificationSignature("test-secret", withKey));
    expect(without.data).not.toHaveProperty("dedupe_key");
  });

  it("refuses attachments over the notification limit before publishing", async () => {
    const { publish, mailer } = harness();
    const big = Buffer.alloc(MAX_ATTACHMENT_BYTES + 1).toString("base64");

    await expect(
      mailer.send({ to: "a@b.ng", subject: "S", template: "B", attachments: [{ filename: "a.pdf", contentType: "application/pdf", contentBase64: big }] }),
    ).rejects.toThrow("limit");
    expect(publish).not.toHaveBeenCalled();
  });
});

