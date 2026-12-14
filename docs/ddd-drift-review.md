# DDD drift review — 30 Nov 2026

Read-only review of `truckmoov-services-ts` and `truckmoov-services-go` against the planned structure. No code was changed. Uncommitted work from another session (onboarding `referralPartner`, `daas-report*`, Go heartbeat files) was read but not judged as finished work.

## The planned structure

Written down in `docs/ddd-architecture.md` in both repos (not inferred).

- Each bounded context has four layers: `domain` (entities, value objects, errors, repository interfaces), `application` (use-cases), `infrastructure` (DB, event bus, providers), `interface` (HTTP/gRPC).
- TS contexts live under `apps/<app>/src/contexts/...`. The doc allows controllers to stay at the app root as the interface entrypoint.
- Go contexts live under `internal/<context>/{domain,application,infrastructure,interfaces}`; `cmd/<service>` is the composition root only.
- Planned next steps (not done yet): value objects for IDs/status, repository contract tests, domain events/outbox.

## What is in good shape

- Every `domain/` folder in both repos is clean: no Nest, MikroORM, SQL driver or infrastructure imports.
- Go has no cross-context imports and no context reads another service's tables. Tracking learns device identity from fleet events (`consume_device_identity.go`) instead of reading fleet tables. This is the pattern the TS side should copy.
- Fleet contexts never import from the fleet app root.
- Entities in contexts have real behaviour (`device.entity.ts`, `installation-order.ts`, `vehicle.entity.ts`, `driver.entity.ts`). The only thin one is `fleet/carriers/domain/entities/carrier.entity.ts` (types only).

## Drift, worst first

### 1. Auth writes fleet's device tables directly
Auth runs raw SQL on `fleet_devices` and `fleet_device_setup_requests` from 13 files, and writes to them in 5:
- `apps/auth/src/manufacturer-stock-import.service.ts:95` — `insert into fleet_devices`
- `apps/auth/src/device-stock-waitlist.repository.ts:137,203,325,380` — `update fleet_devices` (holds stock)
- `apps/auth/src/device-stock-waitlist.service.ts:350,388`, `apps/auth/src/mikro-device-setup-request.repository.ts:228,250,263`, `apps/auth/src/contexts/installation/infrastructure/persistence/mikro-installation.repositories.ts:344,640` — `update fleet_device_setup_requests`

It also runs the other way: `apps/fleet/src/contexts/fleet/device-setup-requests/infrastructure/repositories/mikro-device-setup-request.repository.ts:43,53` writes auth's `device_setup_stock_reviews` and reads `device_stock_waitlist`.

Example: a device setup request's status can be changed by four writers in two apps — the fleet context, an auth root repository, the auth waitlist service and the auth installation context. Each carries its own copy of the status guard in SQL (`where r.status = 'ready_for_installation'`). The `DeviceSetupRequest` entity in fleet never sees those changes.

Why it hurts most: the partner redesign changes who owns devices, stock and installers, so these exact tables will change shape. Today every change has to be made in both apps at once.

Smallest fix: fleet owns `fleet_*` rows; auth asks fleet over an internal endpoint, as it already does for the device catalog (`fleet/devices/infrastructure/http-device-catalog.adapter.ts`) and installation checks (`auth/contexts/installation/infrastructure/connectivity/fleet-installation.adapter.ts`). Move one writer at a time, starting with stock import (see 2).

### 2. Two stock imports, one bypasses the Device entity
Fleet has `contexts/fleet/devices/application/use-cases/import-platform-stock.use-case.ts`, which builds `Device` entities through the repository. Auth has `apps/auth/src/manufacturer-stock-import.service.ts`, which inserts straight into `fleet_devices` with a hard-coded `firmware_version '1.0.0'`, `status 'active'`, `lifecycle_status 'assignable'`, and also inserts into `system_device_models` inline.

Example: any rule added to `Device` (IMEI checks, identity events, Traccar provisioning) is skipped for manufacturer imports.

Smallest fix: auth calls fleet's import use-case through an internal endpoint and drops its own `insert into fleet_devices`.

### 3. Device catalog, SIMs, stock and telecom have no bounded context
Around 130 of auth's 531 root files are device, SIM, stock, installer or telecom code: `create-system-device-model.use-case.ts`, `device-model-catalog.repository.ts`, `system-devices.controller.ts` (since split into device, catalog and action controllers), `device-stock-waitlist.service.ts` (555 lines), `telecom-master.use-cases.ts` (474 lines), about 50 `*-sim*` files, plus `in-memory-*` and `mikro-*` repositories side by side at the root.

Example: a device model is `StoredSystemDeviceModel` in `device-model-catalog.repository.ts` — a row type with `smsCommands: string[]` and no entity. Its rules are spread over `system-device-catalog.validation.ts`, the create/update use-cases and `manufacturer-stock-import.service.ts`. This is exactly what partner companies will own (models and SMS setup commands).

Smallest fix: before the redesign, move files (no behaviour change) into `contexts/device-catalog` (models, SMS commands), `contexts/device-stock` (stock, waitlist, offers) and `contexts/sims` (SIMs, telecom master). Add a `DeviceModel` entity when the partner rules land, not before.

### 4. Installation is split across two apps
Auth `contexts/installation` owns installers and installation orders. Fleet `contexts/fleet/devices` also owns installer-facing work: `get-installation-queue.use-case.ts`, `installation-handover.use-cases.ts`, `installer-devices.use-cases.ts`, `get-installer-guide.use-case.ts`, plus root controllers `installer-devices.controller.ts` and `device-installation.controller.ts`. About 600 lines of workflow rules (verification, installation, stock alternatives) live in the shared lib `libs/shared/devices`.

Example: the installer's "next action" is decided in fleet, the job transition rules in auth (`installation/application/use-cases/support/job-transition.ts`), and verification states in the shared lib.

Smallest fix: write down one owner per concept before the redesign — suggested: installation context owns jobs and installers; fleet devices owns device state only; fleet reads job data through a port. Keep `libs/shared/devices` to shared types and pure helpers.

### 5. Contexts depend on the auth app root
Installation (26 files) and onboarding (29 files) import from the auth root — the wrong direction. Some of these are in `domain/`:
- `contexts/installation/domain/ports/job-issue-recorder.port.ts:3` imports `StoredSupportTicket` from root `support-ticket.repository`.
- `contexts/installation/domain/installer-support.ts:2` imports `SupportTicketChannel` from the same root file.

Most common targets: `activity-log.service` (11), `system-authz` (8), `support-ticket.repository` (7), `platform-alert.publisher` (7), `telecom-master.use-cases` (2).

Smallest fix: give support tickets their own context (it is the most-imported root concept), and have installation's ports use their own types.

### 6. Onboarding application code runs SQL against fleet
`contexts/onboarding/application/services/onboarding-device-inventory.service.ts` and `application-device-allocation.ledger.ts` import `getAuthOrm` from the session context's infrastructure and query `fleet_devices`. They also import root `device-stock-waitlist.repository` and `free-platform-stock.sql`.

Example: `onboarding-device-inventory.service.ts:55` runs `select count(*) from fleet_devices where ...` inside an application service.

Smallest fix: a `DeviceAvailabilityPort` in `onboarding/domain/ports`, with an infrastructure adapter. Once item 1 is done the adapter calls fleet instead of the table.

### 7. Root sprawl and one giant module
- Auth: 531 `.ts` files at the root, 381 in contexts. `app.module.ts` is 2,726 lines.
- Fleet: 116 root files. `contexts/fleet/maintenance` has only `domain/`; its use-cases and repositories (`maintenance-*.use-case.ts`, `mikro-maintenance-*.repository.ts`) sit at the root. Geofences, compliance and fleet groups have no context at all.

Smallest fix: when a context is touched, give it its own Nest module and move its root files in. Don't do a big-bang move.

### 8. Fleet reads auth's billing tables
`mikro-device-quota-reader.ts`, `mikro-vehicle-quota-reader.ts` and `mikro-driver-quota-reader.ts` read `plan_entitlements`, `system_subscription_plans` and `system_tenant_onboardings`. They sit behind a port, so the damage is contained.

Smallest fix: leave as is; swap the adapter for an auth internal call when entitlements change.

### 9. Composition root holds worker logic (Go)
`cmd/notification` has five files besides `main.go` (`dead_letters.go`, `driver_job_instruction.go`, `platform_messaging.go`, `push_fanout.go`, `whatsapp_token_sweep.go`) with worker loops. The plan says `cmd/` wires things only.

Smallest fix: move the loops into `internal/notification/infrastructure` (or `interfaces`) as runnable workers; `main.go` starts them.

### 10. Small duplicates and a stale doc
- The device online/offline rule exists in fleet (`devices/domain/device-heartbeat.ts`) and Go tracking. The TS comment says it mirrors tracking on purpose. Fine for now, but one should own it.
- Fleet has contexts named `dispatch` and `tracking`, the same names as the Go services. Fleet `dispatch` only reads Go over HTTP (fine). Fleet `tracking` evaluates geofences and road speed while Go tracking also raises alerts. The overlap was not checked in depth.
- `docs/ddd-architecture.md` (TS) lists only `auth/session` and four fleet contexts. It misses installation, onboarding, payments, otp, mailbox, mtn and 11 fleet contexts.

## Suggested order

Before the partner redesign starts:
1. Item 3 — carve out `device-catalog`, `device-stock` and `sims` contexts (moves only).
2. Item 4 — decide and write down who owns installers, jobs and device state.
3. Items 1 and 2 — make fleet the only writer of `fleet_*` device tables, starting with stock import.
4. Item 6 — put the onboarding stock check behind a port.

After that, as code is touched:

5. Item 5 — support-ticket context; installation ports stop importing root types.
6. Item 7 — per-context modules; move maintenance, geofences and compliance in.
7. Items 8, 9, 10 — when convenient. Update `ddd-architecture.md` with each move.

## Web (`truckmoov-web`)

The web plan is feature-based, not DDD: `docs/file-structure.md` and `docs/api.md` in that repo. In short, each app's `src/` has only `features/` and `shared/`. No loose `components/`, `pages/`, `hooks/` or `data/` folders. No mock data. Features don't import each other's internals, except the auth store. All backend calls go through `packages/api`.

I checked `apps/main`, `apps/admin` and `apps/installer`, using searches plus spot reads. Not checked: `apps/landing-page` and the internals of `packages/*`. `shared/lib/route.tsx` importing feature pages is not counted as drift, because the doc's own example does it.

The installer app follows the plan almost fully. The other two drift as follows.

### W1. Admin device and SIM screens have not been moved into features
Admin has 103 files in loose `src/components/`, including `devices/` (29), `sims/` (32), `platform/` (19) and `support/` (12), plus `src/pages/platform/` (11: `PlatformDevices.tsx`, `PlatformSIMs.tsx`, `PlatformSmsTemplates.tsx`, …). Main has 85 loose components and 19 loose pages, including the whole `pages/dispatcher/` set.

Why it matters: these are the screens the partner redesign rewrites (device models, SMS commands, stock, SIMs).

Smallest fix: move `components/devices`, `components/sims` and `pages/platform/PlatformDevices|PlatformSIMs` into `features/devices` and `features/sims` before the redesign. Moves only.

### W2. Live screens use mock data
`apps/main/src/data/mockData.ts` is still imported by routed screens:
- `features/communications/components/ui/CampaignBuilderDialog.tsx:250,398` picks campaign recipients from `mockDrivers` (used by `CampaignsPage`).
- `components/jobs/JobCard.tsx` (`mockDrivers`, `mockVehicles`), `components/communications/BroadcastTracker.tsx` and `components/drivers/DriverBehaviorTab.tsx` are reached from the dispatcher routes (`shared/lib/route.tsx:1002,1029`).

Smallest fix: switch them to the fleet drivers and vehicles calls in `packages/api`, then delete `data/mockData.ts`.

### W3. Admin has a second HTTP client that looks broken
`apps/admin/src/lib/backendApi.ts` calls `fetch` directly and reads its own token from localStorage (`backend_jwt`). Nothing in the repo sets that token, and the client falls back to `http://localhost:4000/api`. Its only user, `hooks/useTenants.ts`, calls `/tenants`. I found no services-ts controller serving that route. That hook feeds `features/settings/components/ui/PhoneNumberManagement.tsx`, so that tenant list is probably always empty. I didn't run it.

Smallest fix: use the system tenants call from `packages/api` and delete `backendApi.ts`.

### W4. Main's features import each other's internals
67 imports cross features in `apps/main`, not counting the auth store. The largest is `drivers` → `fleet` (19): UI helpers such as `fleet/components/ui/violations/violationsUi`, `FleetTablePager` and `utils/checkboxFilter`. Admin has 3 and installer has 1.

Smallest fix: move the shared table, pager and filter helpers to `shared/`.

### Web fixing order
W1 before the redesign (same window as backend items 3 and 4). W3 and W2 next, because they are behaviour bugs, not just layout. W4 when touched.
