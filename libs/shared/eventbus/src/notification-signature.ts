import { createHash, createHmac } from "node:crypto";
import type { EventEnvelope } from "./event-envelope";

const SEPARATOR = "\u001f";

/**
 * Must match notification.SignatureFor in the Go service. The tenant is signed in so the subject cannot be
 * rewritten to bill another tenant. Optional fields are appended only when present, so older events sign as before.
 */
export function notificationSignature(secret: string, envelope: EventEnvelope): string {
  const data = envelope.data as Record<string, unknown>;
  const text = (key: string) => (typeof data[key] === "string" ? (data[key] as string) : "");
  const fields = [
    "notification.send.v1",
    envelope.tenant_id,
    envelope.id,
    text("channel"),
    text("recipient"),
    text("notification_type"),
    text("content"),
  ];
  const digest = attachmentsDigest(data.attachments);
  if (digest) fields.push(digest);
  if (text("dedupe_key")) fields.push(`dedupe_key=${text("dedupe_key")}`);
  if (text("image_url")) fields.push(`image_url=${text("image_url")}`);
  const payload = fields.join(SEPARATOR);
  return createHmac("sha256", secret).update(payload).digest("hex");
}

function attachmentsDigest(raw: unknown): string {
  if (!Array.isArray(raw) || raw.length === 0) return "";
  const hash = createHash("sha256");
  for (const item of raw) {
    const fields = (item ?? {}) as Record<string, unknown>;
    for (const key of ["filename", "content_type", "content_base64"]) {
      hash.update(typeof fields[key] === "string" ? (fields[key] as string) : "");
      hash.update(SEPARATOR);
    }
    hash.update("\u001e");
  }
  return hash.digest("hex");
}

export function signNotification<T extends EventEnvelope>(secret: string, envelope: T): T & { sig: string } {
  return { ...envelope, sig: notificationSignature(secret, envelope) };
}
