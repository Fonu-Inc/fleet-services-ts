# DDD fix plan

What we are fixing from `docs/ddd-drift-review.md`, in what order, and what we are deliberately leaving alone. The point is to fix drift on purpose, in planned steps, not as side jobs inside feature work.

Item numbers (1–10, W1–W4) match the review.

## Rules from today

These stop the drift growing while the fixes land.

- No new `.ts` files at the `apps/auth/src` or `apps/fleet/src` root. New code goes in a context. Controllers may stay at the root, as the plan allows.
- No new SQL against another app's tables (`fleet_*` from auth, or auth tables from fleet). Call the owning app's internal endpoint instead.
- No new imports from a context back into the app root.
- Web: no new files in loose `components/`, `pages/`, `hooks/` or `data/`. No new imports of `mockData`.
- A move PR moves code only. A behaviour PR changes behaviour only. Never both in one PR.
- When a context is added or moved, update `docs/ddd-architecture.md` in the same PR.

## Phase 0 — Decide ownership (before any code)

These are product and architecture decisions. Write the answers into this file before Phase 1.

| Concept | Owner (agreed) | Why |
| --- | --- | --- |
| Device rows, lifecycle, verification | fleet `devices` context | Already has the entity and rules |
| Device setup request status | fleet `device-setup-requests` context | Already has the entity |
| Device models and SMS setup commands | auth, new `device-catalog` context | Partner companies will manage these |
| Platform stock, waitlist, stock offers | auth, new `device-stock` context; device rows stay in fleet | Stock is commercial; the devices themselves are fleet's |
| SIMs and telecom master | auth, new `sims` context | Has no home today |
| Installers and installation jobs | auth `installation` context | Already owns orders and installers |
| Installer work queue and handover | fleet `devices`, reading jobs through a port | Depends on device state |
| Partner companies (new) | auth, new `partners` context | Its own concept; `device-catalog` and `device-stock` refer to partners, they don't own them |

Done when: every row is agreed or changed, and the "Partner companies" row is settled.

Status (30 Nov 2026): done. Every proposed owner was accepted as written, and partner companies get a new auth `partners` context.

## Phase 1 — Moves before the redesign (no behaviour change)

Cheap and low risk. This gives the redesign a clear place to land.

1. **Backend 3a — `device-catalog` context.** Move `create-/update-/delete-system-device-model.use-case.ts`, `device-model-catalog.repository.ts`, `mikro-`/`in-memory-device-model-catalog.repository.ts`, `system-device-catalog.validation.ts`, `system-device-model.errors.ts`, `system-device-model.presenter.ts`, `list-/export-system-device-catalog.use-case.ts`, `get-system-device-catalog-reference-data.use-case.ts` and `internal-device-catalog.controller.ts` (the controller stays at the root). Give the context its own Nest module.
   Done when: none of these files is at the auth root, and `app.module.ts` imports the module.
2. **Backend 3b — `device-stock` context.** Move `device-stock-waitlist.*`, `manufacturer-stock-*`, `stock-installation.service.ts`, `free-platform-stock.sql.ts`, `onboarding-stock-alternatives.ts`, `system-device-stock-csv.ts`, `device-setup-payment-settlement.ts` and `device-setup-request-pricing.service.ts`.
   Done when: same as above.
3. **Backend 3c — `sims` context.** Move the ~50 `*sim*` files and `telecom-master.*`.
   Done when: same as above.
4. **Web W1 — admin features.** Move `apps/admin/src/components/devices` and `pages/platform/PlatformDevices.tsx` into `features/devices`, and `components/sims` and `pages/platform/PlatformSIMs.tsx` into `features/sims`.
   Done when: admin builds, and no file is left in `components/devices` or `components/sims`.

Each step is one PR. Lint and typecheck locally; CI runs the tests.

## Phase 2 — One owner per table (behaviour change, before or with the redesign)

This is where the real risk is. Do it one writer at a time. After each step, check in dev that stock, waitlist and installation still work end to end.

5. **Backend 2 — manufacturer stock import goes through fleet.**
   `manufacturer-stock-import.service.ts:95` stops inserting into `fleet_devices` and calls the client auth already has (`fleet-facts.service.ts:313` → `POST /fleet/internal/devices/stock/import`). Catalog-model creation moves into `device-catalog`.
   Watch out: today the insert and the waitlist allocation (`this.stock.allocate(tx)`) run in one transaction. Over HTTP they become two steps, so allocation must run after the import succeeds and must be safe to re-run.
   Done when: auth has no `insert into fleet_devices`.
   Status (30 Nov 2026): done. `ManufacturerStockImportService` creates new models through the `device-catalog` repository, then imports units through `FleetStockPort` (`device-stock/domain/fleet-stock.port.ts`) → `POST /fleet/internal/devices/stock/import`, then allocates in its own transaction. A new model with no imported units is removed again. Fleet's import now reads the catalog uncached, and the preview checks the IMEI check digit as fleet does.
6. **Backend 1a — setup request status has one writer.**
   Add fleet internal endpoints for the status changes auth makes. Switch the writers one at a time: `mikro-device-setup-request.repository.ts` (auth root), then `device-stock-waitlist.service.ts`, then `installation/.../mikro-installation.repositories.ts:344,640`. Each status guard (`where status = 'ready_for_installation'`) moves into the fleet `DeviceSetupRequest` entity.
   Done when: auth has no `update fleet_device_setup_requests`.
   Status (30 Nov 2026): done. Fleet has `POST /fleet/internal/device-setup-requests/:id/{decision,installation-started,payment-confirmed,completed}` (`PlatformSetupRequestStatusUseCases`, guards on the `DeviceSetupRequest` entity, a repeat of the current status succeeds). Auth's root repository and the waitlist service call them through `FleetSetupRequestPort` (`device-stock/domain/fleet-setup-request.port.ts`); installation calls them through `InstallationFleet.advanceSetupRequest`. Stock approval sends the decision last inside its transaction, so a refusal rolls the holds back. Paid-setup and installation changes are sent after the auth transaction commits; a failed call is logged and the request status lags until retried (verify payment re-sends the paid step).
7. **Backend 1b — stock holds go through fleet.**
   `device-stock-waitlist.repository.ts` stops running `update fleet_devices`. Add a fleet internal endpoint that holds and releases N free units of a model. Fleet already has `allocate-from-stock` to model it on.
   Done when: auth has no `update fleet_devices`.
   Status (30 Nov 2026): done. Fleet has `POST /fleet/internal/devices/stock-offers/{hold,release,transfer}` (`StockOfferHoldUseCases`, through the `Device` entity and repository; `stock_offer` is now a `DeviceHoldCause`). The waitlist repository calls them through `FleetStockPort`. Holds made in a transaction that rolls back are released again; releases are sent only after the transaction commits, then allocation re-runs. A failed release after commit leaves the unit held until someone clears it.
8. **Backend 1c — fleet stops writing auth tables.**
   The fleet `device-setup-requests` repository stops writing `device_setup_stock_reviews` and reading `device_stock_waitlist`. It calls the auth `device-stock` context instead.
   Done when: fleet's device-setup-requests infrastructure touches only `fleet_*` tables.
   Status (30 Nov 2026): done. Auth has `POST /auth/internal/device-stock/reviews` and `GET /auth/internal/device-stock/requests/:id/managed` (`internal-device-stock.controller.ts`, fleet service token only). Fleet's repository calls them through `DeviceStockPort` (`device-setup-requests/domain/ports/device-stock.port.ts`, `HttpDeviceStockAdapter`). The review is recorded last inside fleet's submit transaction, so an auth refusal leaves no request; a repeat replaces the review. The managed check fails closed: if auth is down, tenant status changes are refused.
9. **Backend 6 — onboarding stock check behind a port.**
   `onboarding-device-inventory.service.ts` and `application-device-allocation.ledger.ts` use a port. The adapter calls fleet's existing internal device endpoints.
   Done when: no `getAuthOrm` or `fleet_` SQL is left in `onboarding/application`.
   Status (30 Nov 2026): done. `OnboardingDeviceInventoryService` reads counts through `FleetDeviceCountsPort` (`onboarding/domain/ports/fleet-device-counts.port.ts`) → `GET /fleet/internal/devices/stock/available` and `GET /fleet/internal/tenants/:tenantId/device-counts` (`DeviceCountsUseCases`). The ledger only touches onboarding's own table, so it moved to `onboarding/infrastructure/persistence`. When fleet cannot answer, onboarding stock checks now fail with a 503 instead of reading the table.
10. **Backend 4 — installation split.**
    Put the Phase 0 ownership into code. Fleet's queue and handover read jobs through a port, and `libs/shared/devices` keeps only shared types and pure helpers.
    Done when: no workflow rule exists in two places.
    Status (30 Nov 2026): re-scoped and partly done. Fleet's queue and handover read no installation jobs, so no port was needed. The real drift was single-owner rules in `libs/shared/devices`. Moved: verification statuses, next installer action and queue statuses to fleet `devices/domain/device-installation.ts`; `PLATFORM_STOCK_LABEL` to auth `device-stock/domain/platform-stock.ts`. 10b done: the stock review SQL moved into auth `device-stock/infrastructure/persistence/device-request-stock.sql.ts`, and fleet asks for it through `DeviceStockPort.reviewStock` → `POST /auth/internal/device-stock/reviews/preview` (auth's 400s pass through as 400s). Fleet's setup-request infrastructure now touches only `fleet_device_setup_requests`, which completes step 8. `freePlatformStockSql` moved to auth. `libs/shared/devices` has no SQL left. Auth's device-stock repository still reads `fleet_devices` in several queries; those stay until touched.

Final check for Phase 2: `grep -rE "(update|insert into|delete from) +fleet_" apps/auth/src --exclude-dir=migrations` returns nothing. Reads may stay until they are touched.

After-commit calls to fleet (30 Nov 2026): stock releases, payment confirmation and installation steps no longer just log a failure. `FleetSyncRetries` (`apps/auth/src/contexts/fleet-sync`) sends the call, and on an outage queues it in `fleet_sync_retries`; a worker re-sends every minute with backoff. A refusal (409/404) is dropped because fleet has moved on, and a row that fails 12 times is parked with `next_attempt_at` null for someone to look at. Not covered: a crash between auth's commit and the call (no transactional outbox).

## Phase 3 — Bugs on the web (separate from the structure work)

These are user-visible, so they run alongside, not after.

11. **Web W3 — admin tenants list.** `useTenants` switches to the system tenants call in `packages/api`; delete `lib/backendApi.ts`. Confirm first in dev that the Phone Number Management tenant list really is empty today.
12. **Web W2 — mock data in live screens.** `CampaignBuilderDialog`, `JobCard`, `BroadcastTracker` and `DriverBehaviorTab` switch to the real driver and vehicle calls; delete `data/mockData.ts`. Where a backend call is missing, build the endpoint. Don't remove the widget.

## Phase 4 — When the code is touched anyway

No dedicated sprint. Apply these when a PR is already in the area.

- **Backend 5:** a support-ticket context; installation's domain ports stop importing root types.
  Status (30 Nov 2026): done ahead of the partner redesign. 36 support files moved into `apps/auth/src/contexts/support` (`@auth/support`); controllers stay at the root. Installation's domain no longer imports the app root. The support context itself still imports root files (`system-authz`, `fleet-facts.service` and a few others).
- **Backend 7:** per-context Nest modules for auth's root; move fleet's maintenance, geofence, compliance and fleet-group files into contexts.
- **Web W4:** move the fleet table, pager and filter helpers that `drivers` uses into `shared/`.

## Not handling now

Parked on purpose. Don't fix these as side jobs.

- **Backend 8:** fleet's quota readers read auth billing tables. They sit behind a port, so the damage is contained. Revisit when entitlements change.
- **Backend 9:** worker loops in Go's `cmd/notification`. This is cosmetic and the Go repo is otherwise clean.
- **Backend 10:** the heartbeat rule in TS and Go (mirrored on purpose), and the overlap between fleet `tracking` and Go tracking alerts (not investigated yet).
- The planned DDD extras (value objects for IDs and status, repository contract tests, outbox). They are good, but they are not drift.
- The ~400 other auth root files (billing, AI, wallet, mailbox, access). Move them only under the Phase 4 rule.
- Landing page and `packages/*` in the web repo. Not reviewed.
- Waybills and invoices. Out of scope.

## Tracking

One ClickUp card per numbered step (1–12), created when you say. Phase 0 is one card for the decisions.
