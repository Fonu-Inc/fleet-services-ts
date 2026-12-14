import { Inject, Injectable, Logger } from "@nestjs/common";
import axios from "axios";
import { AppConfigService } from "@shared/config";
import { type ServiceCaller, createServiceCaller } from "@shared/identity";
import type {
  DispatchActiveJobsMap,
  DispatchJob,
  DispatchJobFilters,
  DispatchJobWaypoint,
  DispatchJobsReader,
} from "../domain/ports/dispatch-jobs-reader.port";
import { EMPTY_ACTIVE_JOBS_MAP } from "../domain/ports/dispatch-jobs-reader.port";
import { SharedRead } from "../../../../utils/shared-read";
import { errorMessage, orFallback } from "@shared/errors";

// Reports, rosters and rankings each page every job out of dispatch; ten seconds of reuse keeps that one read per tenant.
const JOB_LIST_TTL_MS = 10_000;
const DEGRADED = Symbol("dispatch-read-degraded");

const REQUEST_TIMEOUT_MS = 10_000;
const JOBS_PAGE_SIZE = 100;
// shortcut: stops at 5,000 jobs per tenant, move aggregates into Go once a tenant gets near it.
const MAX_JOBS_PAGES = 50;
const JOBS_PAGE_CONCURRENCY = 6;

type DispatchJobEnvelope = {
  status?: boolean;
  message?: string;
  data?: DispatchJobApi[] | null;
  meta?: { total?: number; page?: number; limit?: number; totalPages?: number } | null;
};

type DispatchJobStopApi = {
  address?: string;
  latitude?: number | null;
  longitude?: number | null;
};

type DispatchJobPunctualityApi = {
  deadline?: string;
  completed_at?: string;
  traffic_allowance_seconds?: number;
  lateness_seconds?: number;
  on_time?: boolean;
};

type DispatchJobApi = {
  id?: string;
  reference?: string;
  status?: string;
  assigned_vehicle_id?: string;
  assigned_driver_id?: string;
  amount_ngn?: number;
  created_at?: string;
  updated_at?: string;
  delivered_at?: string | null;
  deadline?: string;
  time_window?: { pickup_start?: string | null } | null;
  pickup?: DispatchJobStopApi;
  dropoff?: DispatchJobStopApi;
  punctuality?: DispatchJobPunctualityApi | null;
  pod_attachments?: Array<{ uploaded_at?: string }> | null;
};

type DispatchActiveJobApi = {
  job_id?: string;
  reference?: string;
  status?: string;
  assigned_driver_id?: string;
  assigned_vehicle_id?: string;
  route_shape?: string;
  route_encoding?: string;
  waypoints?: Array<{
    sequence?: number;
    type?: string;
    address?: string;
    latitude?: number | null;
    longitude?: number | null;
  }>;
};

type DispatchActiveJobsMapEnvelope = {
  data?: {
    jobs?: DispatchActiveJobApi[] | null;
    counts?: {
      active_deliveries?: number;
      stops?: number;
      pickups?: number;
      dropoffs?: number;
    } | null;
  } | null;
};

@Injectable()
export class HttpDispatchJobsReader implements DispatchJobsReader {
  private readonly logger = new Logger(HttpDispatchJobsReader.name);
  private readonly jobLists = new SharedRead<DispatchJob[]>(JOB_LIST_TTL_MS);

  private readonly caller: ServiceCaller;

  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {
    this.caller = createServiceCaller(config, "fleet");
  }

  /** Every job, read once per tenant and filter for all concurrent callers and reused briefly. A degraded read is not kept. */
  async listJobs(tenantId: string, filters?: DispatchJobFilters): Promise<DispatchJob[]> {
    try {
      return [...await this.jobLists.get(`${tenantId}|${JSON.stringify(this.filterParams(filters))}`, async () => {
        const jobs = await this.readAllJobs(tenantId, filters);
        if (jobs === null) throw DEGRADED;
        return jobs;
      })];
    } catch (error) {
      if (error === DEGRADED) return [];
      throw error;
    }
  }

  private async readAllJobs(tenantId: string, filters?: DispatchJobFilters): Promise<DispatchJob[] | null> {
    const headers = this.caller.headers("dispatch", { tenantId, legacyRole: "DISPATCHER" });
    if (!headers) {
      this.logger.warn("dispatch read skipped: missing JWT secret or tenant");
      return [];
    }

    // Pages are read newest first, so a job created mid-read shifts the rest down and repeats; keep each id once.
    const jobs = new Map<string, DispatchJob>();
    const fetchPage = async (page: number) => {
      const res = await axios.get<DispatchJobEnvelope>(`${this.baseUrl()}/dispatch/jobs`, {
        params: {
          ...this.filterParams(filters),
          page,
          limit: JOBS_PAGE_SIZE,
          enrich: "false",
        },
        headers,
        timeout: REQUEST_TIMEOUT_MS,
        validateStatus: () => true,
      });
      // A list missing later pages would look complete to reports and money figures, so any failed page empties it.
      if (res.status < 200 || res.status >= 300 || !Array.isArray(res.data?.data)) {
        this.logger.warn(`dispatch read returned ${res.status} on page ${page}; degrading to empty jobs`);
        return null;
      }
      for (const job of res.data.data.map((j) => this.toDomain(j))) jobs.set(job.id, job);
      return { count: res.data.data.length, totalPages: res.data.meta?.totalPages };
    };

    return orFallback(async () => {
      const first = await fetchPage(1);
      if (!first) return null;
      const knownTotal = first.totalPages;
      if (knownTotal === undefined ? first.count < JOBS_PAGE_SIZE : knownTotal <= 1) return [...jobs.values()];

      const lastPage = Math.min(knownTotal ?? MAX_JOBS_PAGES, MAX_JOBS_PAGES);
      for (let start = 2; start <= lastPage; start += JOBS_PAGE_CONCURRENCY) {
        const batch = Array.from({ length: Math.min(JOBS_PAGE_CONCURRENCY, lastPage - start + 1) }, (_, i) => start + i);
        const pages = await Promise.all(batch.map(fetchPage));
        if (pages.some((page) => page === null)) return null;
        if (knownTotal === undefined && pages.some((page) => page!.count < JOBS_PAGE_SIZE)) return [...jobs.values()];
      }
      if ((knownTotal ?? MAX_JOBS_PAGES + 1) > MAX_JOBS_PAGES) {
        this.logger.warn(`dispatch read stopped at ${MAX_JOBS_PAGES} pages (${jobs.size} jobs)`);
      }
      return [...jobs.values()];
    }, null, (error) => this.logger.warn(`dispatch read failed: ${errorMessage(error)}; degrading to empty jobs`));
  }

  async pageJobs(tenantId: string, filters: DispatchJobFilters, limit: number): Promise<{ jobs: DispatchJob[]; total: number } | null> {
    const headers = this.caller.headers("dispatch", { tenantId, legacyRole: "DISPATCHER" });
    if (!headers) return null;
    return orFallback(async () => {
      const res = await axios.get<DispatchJobEnvelope>(`${this.baseUrl()}/dispatch/jobs`, {
        params: { ...this.filterParams(filters), page: 1, limit, enrich: "false" },
        headers,
        timeout: REQUEST_TIMEOUT_MS,
        validateStatus: () => true,
      });
      if (res.status < 200 || res.status >= 300 || !Array.isArray(res.data?.data)) {
        this.logger.warn(`dispatch page read returned ${res.status}`);
        return null;
      }
      const jobs = res.data.data.map((j) => this.toDomain(j));
      return { jobs, total: res.data.meta?.total ?? jobs.length };
    }, null, (error) => this.logger.warn(`dispatch page read failed: ${errorMessage(error)}`));
  }

  private filterParams(filters?: DispatchJobFilters): Record<string, string> {
    return {
      ...(filters?.status ? { status: filters.status } : {}),
      ...(filters?.driverId ? { driver_id: filters.driverId } : {}),
      ...(filters?.vehicleId ? { vehicle_id: filters.vehicleId } : {}),
      ...(filters?.createdFrom ? { created_from: filters.createdFrom } : {}),
      ...(filters?.createdTo ? { created_to: filters.createdTo } : {}),
    };
  }

  async getJob(tenantId: string, jobId: string): Promise<DispatchJob | null> {
    const headers = this.caller.headers("dispatch", { tenantId, legacyRole: "DISPATCHER" });
    if (!headers || !jobId) return null;
    return orFallback(async () => {
      const res = await axios.get<{ data?: DispatchJobApi | null }>(
        `${this.baseUrl()}/dispatch/jobs/${encodeURIComponent(jobId)}`,
        { headers, timeout: REQUEST_TIMEOUT_MS, validateStatus: () => true },
      );
      if (res.status < 200 || res.status >= 300 || !res.data?.data) return null;
      return this.toDomain(res.data.data);
    }, null, (error) => this.logger.warn(`dispatch job read failed: ${errorMessage(error)}`));
  }

  async listActiveJobsMap(tenantId: string): Promise<DispatchActiveJobsMap> {
    const headers = this.caller.headers("dispatch", { tenantId, legacyRole: "DISPATCHER" });
    if (!headers) {
      this.logger.warn("dispatch map read skipped: missing JWT secret or tenant");
      return EMPTY_ACTIVE_JOBS_MAP;
    }

    return orFallback(async () => {
      const res = await axios.get<DispatchActiveJobsMapEnvelope>(`${this.baseUrl()}/dispatch/jobs/map`, {
        headers,
        timeout: REQUEST_TIMEOUT_MS,
        validateStatus: () => true,
      });

      if (res.status < 200 || res.status >= 300 || !res.data?.data) {
        this.logger.warn(`dispatch map read returned ${res.status}; degrading to an empty map`);
        return EMPTY_ACTIVE_JOBS_MAP;
      }

      const payload = res.data.data;
      return {
        jobs: (payload.jobs ?? []).map((job) => ({
          jobId: job.job_id ?? "",
          reference: job.reference ?? "",
          status: job.status ?? "",
          assignedDriverId: job.assigned_driver_id ?? null,
          assignedVehicleId: job.assigned_vehicle_id ?? null,
          routeShape: job.route_shape ?? null,
          routeEncoding: job.route_encoding ?? null,
          waypoints: (job.waypoints ?? []).map((waypoint, index) => this.toWaypoint(waypoint, index)),
        })),
        counts: {
          activeDeliveries: payload.counts?.active_deliveries ?? 0,
          stops: payload.counts?.stops ?? 0,
          pickups: payload.counts?.pickups ?? 0,
          dropoffs: payload.counts?.dropoffs ?? 0,
        },
      };
    }, EMPTY_ACTIVE_JOBS_MAP, (error) => this.logger.warn(`dispatch map read failed: ${errorMessage(error)}; degrading to an empty map`));
  }

  private toWaypoint(
    waypoint: { sequence?: number; type?: string; address?: string; latitude?: number | null; longitude?: number | null },
    index: number,
  ): DispatchJobWaypoint {
    const type = waypoint.type === "pickup" || waypoint.type === "dropoff" ? waypoint.type : "stop";
    return {
      sequence: waypoint.sequence ?? index,
      type,
      address: waypoint.address ?? "",
      latitude: waypoint.latitude ?? null,
      longitude: waypoint.longitude ?? null,
    };
  }

  private toDomain(j: DispatchJobApi): DispatchJob {
    return {
      id: j.id ?? "",
      reference: j.reference ?? "",
      status: j.status ?? "",
      assignedVehicleId: j.assigned_vehicle_id ?? null,
      assignedDriverId: j.assigned_driver_id ?? null,
      amountNgn: j.amount_ngn ?? 0,
      createdAt: j.created_at ?? "",
      updatedAt: j.updated_at ?? "",
      deliveredAt: j.delivered_at ?? null,
      pickupAddress: j.pickup?.address ?? null,
      dropoffAddress: j.dropoff?.address ?? null,
      deadline: j.deadline ?? null,
      pickupStart: j.time_window?.pickup_start ?? null,
      punctuality: j.punctuality
        ? {
            deadline: j.punctuality.deadline ?? "",
            completedAt: j.punctuality.completed_at ?? "",
            trafficAllowanceSeconds: j.punctuality.traffic_allowance_seconds ?? 0,
            latenessSeconds: j.punctuality.lateness_seconds ?? 0,
            onTime: j.punctuality.on_time ?? false,
          }
        : null,
      podUploadedAt: (j.pod_attachments ?? []).flatMap((a) => (a.uploaded_at ? [a.uploaded_at] : [])),
    };
  }

  private baseUrl(): string {
    return this.config.dispatch.serviceUrl.replace(/\/+$/, "");
  }
}
