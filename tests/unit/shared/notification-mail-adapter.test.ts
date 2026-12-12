import { describe, expect, it, vi } from "vitest";
import { notificationSignature, type EventEnvelope } from "@shared/eventbus";
import { MailerService, NotificationMailAdapter } from "@shared/mailer";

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
});
