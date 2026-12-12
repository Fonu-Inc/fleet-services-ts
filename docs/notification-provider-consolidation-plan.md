# Plan: the notification service owns every email and SMS provider

Status: approved for implementation, written 7 Dec 2026. No code has changed yet.

## Goal

The Go notification service (`truckmoov-services-go`, `cmd/notification`, `internal/notification`) is the only service that holds email and SMS provider secrets and the only one that talks to Dotgo or the SMTP relay. Auth and fleet in this repo hand every message to it, either over NATS or, for codes a person is waiting for, over one synchronous internal HTTP call.

Why: on 7 Dec 2026 staging email broke because notification's SMTP settings pointed at an unverified domain while auth's separate SES settings worked. Two copies of one secret drift. With one owner, one fix covers every message, and every message gets a row in `notification_delivery_log`.

## Where things stand today

- **Email.** Auth and fleet each send through `libs/shared/mailer` (`MailerService` → `SmtpMailAdapter`/`SesMailAdapter`, HTML body) using their own `SMTP_*` in Doppler `stg_auth` and `stg_fleet`. Notification has its own `SMTP_*` (now the same SES values, copied on 7 Dec) and `SMTPEmailMessageProvider`, which sends **plain text only** (`Content-Type: text/plain`).
- **SMS goes the other way round.** Auth holds the Dotgo transactional account (`DOTGO_TRANSACTIONAL_*`, `DOTGO_BASE_URL`, `DOTGO_CALLBACK_URL`, `DOTGO_WEBHOOK_SECRET`) in `apps/auth/src/contexts/otp/`. Notification has no Dotgo credentials: its `AuthSMSMessageProvider` posts every SMS (tenant messages, alerts, campaigns) to auth's `POST /auth/internal/otp/send`. Auth's own sends (onboarding code, installer job SMS) call `UnifiedSmsService` in-process and leave no delivery record, only a `sms_sent:<reference>` log line.
- **Delivery receipts** already go to notification: auth sets Dotgo's `callback_url` to `DOTGO_CALLBACK_URL?token=<DOTGO_WEBHOOK_SECRET>`, which is notification's public `/notify/sms/webhook`. Receipts for auth's in-process sends match no outbox row and are dropped.
- **NATS path.** `TenantNotificationPublisher` publishes a signed `tm.<tenant>.notification.send` (`recipient`, `channel`, `content`, `notification_type`). Notification's `ConsumeNotificationUseCase` turns it into `SendMessageUseCase`: outbox row, wallet charge (never for the `system` tenant; email is never billable), provider call, delivery log, delivery event. A handler error makes JetStream redeliver, up to 8 deliveries, then the event is dead-lettered to `tm.system.dlq.*` and can be replayed from the admin dead-letters screen.
- **Login 2FA is TOTP** (`two-factor.use-cases.ts`, authenticator app). No login code is ever sent by email or SMS, so the only codes a person waits on are the onboarding contact-verification codes.

## Inventory of direct sends

"Direct" means the TS service itself opens the provider connection. Decision key: **NATS** = fire-and-forget through notification's existing `notification.send` consumer; **HTTP** = synchronous call to notification, result returned to the caller.

| # | File (`truckmoov-services-ts/`) | Message kind | Channel | Today | Decision |
|---|---|---|---|---|---|
| 1 | `apps/auth/src/contexts/auth/session/infrastructure/auth-notifier.adapter.ts` | Tenant, platform and installer user invites | email | MailerService | NATS |
| 2 | same file | Password reset link | email | MailerService | NATS |
| 3 | same file | Account email-verification link | email | MailerService | NATS |
| 4 | `apps/auth/src/contexts/onboarding/infrastructure/notifications/mailer-onboarding-verification.notifier.ts` (`sendEmailCode`) | Onboarding contact-verification code | email | MailerService | **HTTP** |
| 5 | same file (`sendSmsCode`) | Onboarding contact-verification code (OTP, deduped per application) | SMS | UnifiedSmsService | **HTTP** |
| 6 | `.../notifications/mailer-onboarding-decision.notifier.ts` | Application rejected, changes requested, resume links | email | MailerService | NATS |
| 7 | `.../notifications/mailer-onboarding-admin.notifier.ts` | New-application alert to every platform admin | email | MailerService | NATS |
| 8 | `.../notifications/mailer-enforcement.notifier.ts` | Billing enforcement: due today, overdue, last reminder, paused, renewal invoice, restored | email | MailerService | NATS |
| 9 | `.../notifications/mailer-invoice.notifier.ts` | Billing invoice | email | MailerService | NATS |
| 10 | `apps/auth/src/contexts/onboarding/infrastructure/sweeps/device-allocation-sweep.service.ts` | Devices back in stock for an application | email | MailerService | NATS |
| 11 | `apps/auth/src/contexts/device-stock/application/services/device-stock-waitlist.service.ts` (`sendPending`) | Waitlist joined, stock offer with pay link | email | MailerService, or NATS when `MAIL_TRANSPORT=null` | NATS (only path) |
| 12 | `apps/auth/src/contact-enquiry.ts` | Website contact enquiry to the support inbox | email | MailerService | NATS |
| 13 | `apps/auth/src/contexts/installation/application/services/installer-notifier.service.ts` | Installer `job_assigned` SMS (the email copy already goes over NATS) | SMS | UnifiedSmsService | NATS |
| 14 | `apps/auth/src/contexts/otp/internal-otp.controller.ts` | Every SMS notification sends (tenant messages, alerts, campaigns), relayed from Go's `AuthSMSMessageProvider` | SMS | UnifiedSmsService → Dotgo | Retired: notification calls Dotgo itself |
| 15 | `apps/fleet/src/compliance-reminder-send.service.ts` | Compliance documents expiring | email | MailerService | NATS |
| 16 | `apps/fleet/src/driver-licence-reminders.service.ts` | Driver licence expiring or expired | email | MailerService | NATS |
| 17 | `apps/fleet/src/maintenance-reminder.service.ts` | Vehicles due for maintenance | email | MailerService | NATS |

Plumbing files in the same search, changed or deleted rather than migrated one by one: `libs/shared/mailer/src/*` (gains the notification transport, loses SMTP and SES), `apps/auth/src/contexts/otp/unified-sms.service.ts` and `dotgo-transactional-sms.provider.ts` (move to Go, then deleted), `apps/auth/src/app.module.ts` (provider wiring).

Out of scope, stays as it is:

- `apps/auth/src/contexts/mailbox/smtp-imap.mail-sender.ts` sends mail from a tenant's **own connected mailbox** with credentials the tenant saved in the database. That is the tenant's server, not a platform provider secret, and it must keep sending as them.
- `libs/shared/sms` (`DotgoSmsAdapter`, `SMS_TRANSPORT`, `DOTGO_API_URL`, `DOTGO_API_KEY`, `DOTGO_SENDER_ID`) has no importer outside itself. It is dead code and is deleted in step 7 with its secrets.

## Decision per kind

### Fire-and-forget (rows 1–3, 6–13, 15–17): NATS

Every one of these is sent after the business action has already happened, and the HTTP response to the user does not depend on the message arriving. NATS gives them a durable hand-off and redelivery that SMTP never had.

- **Email rows move with no call-site change.** Add a `NotificationMailAdapter` to `libs/shared/mailer` selected by `MAIL_TRANSPORT=notification`. It takes the already-rendered `MailMessage` (`to`, `subject`, HTML `body`) and publishes a signed `tm.system.notification.send` with `channel: "email"`, `content: "<subject>\n\n<html>"`, `content_type: "html"`, `notification_type` (passed through a new optional `kind` on `SendMailOptions`; untagged sends log as `email`), tenant `system`. It publishes with `requireAck`, so a NATS outage throws exactly where an SMTP outage throws today, and each caller's existing error handling (sweep retries next run, waitlist backoff table, request returns an error) keeps working unchanged.
- **System tenant for every platform email**, fleet reminders included. Email is not billable, and the mailer has no tenant in hand. Showing fleet reminders in a tenant's own delivery-log screen is not part of this migration.
- **Row 13 (installer SMS)** calls the `TenantNotificationPublisher.publish()` it already has injected, with `channel: "sms"`, tenant `system` (platform pays, same as today), and an event id derived from the notice's existing `dedupeKey`. Its try/catch stays: the SMS stays best-effort.
- **Row 11** loses its `transport === 'null'` special case and always calls the mailer, which now publishes. Its `device_stock_email` state becomes `Sent` once the publish is acked.
- **Rows 6 and similar that return `{ delivered: true }`** now mean "accepted by notification". The truth about delivery is the `notification_delivery_log` row. No caller branches on the difference.

### Latency-critical (rows 4–5): synchronous HTTP

The applicant is on the verification screen waiting for the code, and the use case already turns a send failure into `VerificationDispatchError` so the screen can say "we couldn't send your code". That contract needs an answer within seconds, so these two stay synchronous.

- **New route in notification: `POST /notify/internal/send`**, audience `Service` only (auth is the only allowed caller), so no tenant token can send as the platform. Body: `channel` (`email`|`sms`), `to`, `subject` (email), `body`, `content_type` (`text`|`html`), `notification_type`, optional `otp`, optional `dedupe_key`. It runs `SendMessageUseCase` inline for tenant `system` and answers `200 {message_id, status, provider_message_id}`, `502` on provider failure, `503` when the channel's provider is not configured. A separate route rather than widening `/notify/messages/send`, which tenants can call.
- **Auth client:** a small `NotificationSendClient` in `apps/auth/src/contexts/onboarding/infrastructure/notifications/`, written like `apps/auth/src/tracking-gate.client.ts` (axios, `InternalCallerService.headers('notification', { tenantId: SYSTEM_TENANT_ID })`, `config.app.notificationServiceUrl`). Timeout 12 s: notification's own Dotgo call keeps auth's current 10 s, plus headroom. **One attempt, no automatic retry**: a timeout may still have delivered the code, and the applicant has a "resend code" button guarded by the dedupe window.
- **When notification is down or the provider fails:** the client throws, the notifier throws `VerificationDispatchError('EMAIL'|'SMS')`, and the applicant sees the existing "couldn't send your code, try again" message, which is what happens today when Dotgo or SES fails. There is **no fallback to a direct provider in auth**: a fallback means auth keeps the secrets, which is the thing being removed. Availability is covered on the notification side instead: 2 replicas (already the deployment default) with a PodDisruptionBudget of `minAvailable: 1`, and a platform alert when `/notify/internal/send` returns 5xx more than 5 times in 5 minutes.
- **Never over NATS.** A code that arrives after redelivery is useless and confusing; the applicant retries instead.

### The relay (row 14): notification calls Dotgo itself

Port `dotgo-transactional-sms.provider.ts` to Go as `infrastructure/dotgo_sms_message_provider.go` (same endpoint, account-token header, recipient normalisation, sender mask, 10 s timeout, `callback_url` with `?token=`), implementing `TrackedMessageProvider`. It replaces `AuthSMSMessageProvider` in `cmd/notification/main.go`. After that no SMS crosses auth.

## Dedupe keys

| Path | Key | Where it is enforced |
|---|---|---|
| NATS email from the mailer adapter | Random UUID envelope id per `send()` call | Callers already stop repeats with their own state (sweep ledgers, `device_stock_email` rows, `emailed_at`, reminder `sent` marks). Notification turns the envelope id into message id `msg-<id>`, so a JetStream redelivery reuses it. |
| NATS installer SMS (row 13) | Envelope id = SHA-256 hex of `installer_sms:<notice dedupeKey>` | Same `msg-<id>` rule; the installer inbox row's `dedupeKey` already stops a second notice upstream. |
| NATS consumer, all messages | `msg-<envelope id>` | **New guard in `SendMessageUseCase`:** when a `MessageID` is given and the outbox already holds that id as `sent` or `delivered`, return it without calling the provider. Today a redelivery after a successful send but a lost ack sends the message twice. Must ship before any traffic moves. |
| Sync OTP (rows 4–5) | Redis `SET NX` on `otp:dedup:<dedupe_key>:<normalised to>:<sha256(otp)[:16]>`, TTL `OTP_DEDUP_WINDOW_S` (default 45) | Moved from `UnifiedSmsService` to notification unchanged: same key shape, slot released when the provider call fails, suppressed duplicates answer `200` with no provider call. `dedupe_key` is the onboarding application id, so two applicants sharing a phone each get their code. |

**OTP codes are not stored in clear.** When `otp` is present, notification sends the real text to the provider but writes the outbox content and `notification_delivery_log.content` with the code replaced by `••••••`. Today these codes are in no log at all; moving them must not put them in one.

## Retries

- **NATS publish (TS side):** `requireAck`. A failed publish throws into the caller; nothing is lost silently. The swallowing `TenantNotificationPublisher.notify()` is not used for any migrated message.
- **NATS consume (Go side):** provider error → handler returns error → JetStream redelivers with the existing back-off, up to 8 deliveries, then the dead-letter subject, replayable from the admin dead-letters screen. The new `msg-<id>` guard keeps replays from double-sending.
- **Sync HTTP:** no automatic retry anywhere (see above). The person retries.
- **Sweeps and tables that already retry** (waitlist `attempts`/exponential back-off, enforcement and reminder sweeps) keep doing so; they now retry the publish rather than the SMTP call.

## Dotgo delivery-receipt webhook

Notification owns it, as it already does: `GET/POST /notify/sms/webhook`, token compared in constant time against `DOTGO_WEBHOOK_SECRET`. After step 1 notification also builds the `callback_url` itself, so `DOTGO_CALLBACK_URL` and `DOTGO_WEBHOOK_SECRET` live only in `stg_notification` and both are deleted from `stg_auth`. Receipts for the onboarding code and installer SMS start matching outbox rows (they used to be dropped), so those messages show `delivered`/`failed` in the delivery log for the first time.

## Order of migration

Each step deploys on its own and leaves every message working. Steps 0–2 are Go only and move no TS traffic; every TS step is a config flip or a small change that is reverted by flipping back while the old secrets still exist.

0. **Go groundwork, no traffic change.** In `internal/notification`: the `msg-<id>` already-sent guard in `SendMessageUseCase`; HTML email (`content_type: "html"` in the bus event and the internal route → `SMTPEmailMessageProvider` sends `text/html`; plain text stays the default for existing tenant messages); OTP masking in outbox and delivery log. Tests for each.
1. **Notification calls Dotgo directly.** Add `DotgoSMSMessageProvider` and config `DOTGO_BASE_URL`, `DOTGO_TRANSACTIONAL_ACCOUNT_ID`, `DOTGO_TRANSACTIONAL_API_TOKEN`, `DOTGO_TRANSACTIONAL_SENDER_MASK`, `DOTGO_CALLBACK_URL`. Copy those values from `stg_auth` into `stg_notification` (same Dotgo account, so receipts and billing do not change). `main.go` uses the direct provider when `DOTGO_TRANSACTIONAL_API_TOKEN` is set and `AuthSMSMessageProvider` otherwise. Deploy, send one tenant SMS on staging, and confirm the delivery-log row goes `sent` → `delivered` from the receipt. Auth's own SMS still go direct from auth meanwhile; both use the same account and callback, so nothing breaks. Next Go deploy deletes `AuthSMSMessageProvider` and the fallback.
2. **Sync route.** Add `POST /notify/internal/send` with the OTP dedupe and masking, a PodDisruptionBudget in `deploy/k8s/notification`, and the 5xx platform alert. Deploy. Nothing calls it yet.
3. **Onboarding codes over HTTP (rows 4–5).** `MailerOnboardingVerificationNotifier` uses `NotificationSendClient` for both email and SMS instead of `MailerService` and `UnifiedSmsService`. Check `NOTIFICATION_SERVICE_URL` in `stg_auth` points at the Go service's real port (Go deploys use `3003`; the TS default is `3004`). Verify on staging: request an email code and an SMS code on an onboarding application, receive both, see both rows in the delivery log with masked codes, and request the SMS code twice within 45 s to see the second suppressed.
4. **Installer SMS over NATS (row 13).** Swap the `UnifiedSmsService` call for `publisher.publish(..., eventId)`. Verify one auto-assigned job on staging sends the SMS and logs it.
5. **All mailer email over NATS (rows 1–3, 6–12, 15–17).** Ship `NotificationMailAdapter`, the optional `kind` on `SendMailOptions` (set it at each call site to the message kind in the table), and the row-11 simplification. Then flip `MAIL_TRANSPORT=notification` in `stg_auth`, check one invite, one password reset and one contact enquiry arrive as HTML, then flip `stg_fleet` and run a reminder sweep for a test tenant. Rollback is flipping back to `smtp`; the SMTP secrets are still there.
6. **Soak for 7 days on staging.** Every `notification_type` from the table appears in `notification_delivery_log`; auth and fleet logs show no `sms_sent:` lines and no SMTP connections; `/auth/internal/otp/send` receives no requests.
7. **Delete the old paths in TS.** `apps/auth/src/contexts/otp/` (`unified-sms.service.ts`, `dotgo-transactional-sms.provider.ts`, `internal-otp.controller.ts`) and `SendOtpDto`; `libs/shared/sms`; `SmtpMailAdapter` and `SesMailAdapter` with their `MAIL_TRANSPORT` branches; the `otpSms`, `sms` and `mail.smtp` getters in `app-config.service.ts`; their wiring in `apps/auth/src/app.module.ts`. `nodemailer` stays as a dependency because the tenant mailbox sender uses it. Update `docs/auth-api-reference.md` to drop the internal OTP route.
8. **Delete the secrets below** from Doppler once step 7 is deployed in staging.
9. **Production.** Doppler `prd` is still a single config with no per-service split. When the per-service `prd_*` configs are created, create them in the end state: email and SMS provider secrets in the notification config only. Steps 0–7 ship to production in the same order; `prd`'s `DOTGO_API_KEY`, `DOTGO_API_URL`, `DOTGO_SENDER_ID` and `SMS_TRANSPORT` belong to the dead `libs/shared/sms` adapter and are deleted with step 8.

## Secrets at the end

Checked against Doppler project `truckmoov` on 7 Dec 2026 (names only).

**Delete from `stg_auth`:**
`SMTP_HOST`, `SMTP_PORT`, `SMTP_USERNAME`, `SMTP_PASSWORD`, `MAIL_FROM`,
`DOTGO_BASE_URL`, `DOTGO_TRANSACTIONAL_ACCOUNT_ID`, `DOTGO_TRANSACTIONAL_API_TOKEN`, `DOTGO_TRANSACTIONAL_SENDER_MASK`, `DOTGO_CALLBACK_URL`, `DOTGO_WEBHOOK_SECRET`,
`DOTGO_API_URL`, `DOTGO_API_KEY`, `DOTGO_SENDER_ID`, `SMS_TRANSPORT`.

**Delete from `stg_fleet`:** `SMTP_HOST`, `SMTP_PORT`, `SMTP_USERNAME`, `SMTP_PASSWORD`, `MAIL_FROM`.

**Delete from `stg_notification`:** `SMS_SERVICE_URL`, `SMS_SERVICE_USER_NAME`, `SMS_SERVICE_PASSWORD`, `SMS_SERVICE_SENDER_ID`, `MAIL_TRANSPORT` (no code in either repo reads them).

**Keep / set:**

- `stg_auth` and `stg_fleet`: `MAIL_TRANSPORT=notification`, `EVENT_SIGNING_SECRET` (signs the bus events), `NOTIFICATION_SERVICE_URL` (auth's sync client), `AWS_REGION` (used beyond mail). `MAILBOX_*` stay: they drive the tenant mailbox, not a provider.
- `stg_notification`, the only holder of provider secrets: `SMTP_HOST`, `SMTP_PORT`, `SMTP_USERNAME`, `SMTP_PASSWORD`, `MAIL_FROM` (plus `SMTP_FROM_NAME` if the sender name should differ from the code default `FleetPro`), `DOTGO_BASE_URL`, `DOTGO_TRANSACTIONAL_ACCOUNT_ID`, `DOTGO_TRANSACTIONAL_API_TOKEN`, `DOTGO_TRANSACTIONAL_SENDER_MASK`, `DOTGO_CALLBACK_URL`, `DOTGO_WEBHOOK_SECRET`, `OTP_DEDUP_WINDOW_S` if 45 s is changed.
