import type { Provider } from '@nestjs/common';
import { FleetSyncRetries } from './infrastructure/fleet-sync-retries';
import { FleetSyncRetryWorker } from './infrastructure/fleet-sync-retry.worker';

export const fleetSyncProviders: Provider[] = [FleetSyncRetries, FleetSyncRetryWorker];
