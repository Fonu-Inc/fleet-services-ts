import { Inject, Injectable, Optional } from "@nestjs/common";
import { randomUUID } from "crypto";
import {
  COMPLIANCE_DOCUMENT_REPOSITORY,
  type ComplianceDocumentFilters,
  type ComplianceDocumentRepository,
  type ComplianceDocumentStatus,
  type StoredComplianceDocument,
  CLEARED_REMINDERS,
  computeDocumentStatus,
} from "./compliance-document.repository";
import { ComplianceReminderWindowService } from "./compliance-reminder-window.service";
import { VEHICLE_REPOSITORY, type VehicleRepository } from "./contexts/fleet/vehicles/domain/repositories/vehicle.repository";
import { exportDate, humanize } from "./utils/export-format";
import { toCsv } from "./utils/csv";

export class ComplianceDocumentNotFoundError extends Error {}

/** The papers every vehicle must carry; one with no document on file is missing. */
export const REQUIRED_VEHICLE_PAPERS = ["vehicle_license", "roadworthiness_certificate"] as const;

export function missingVehiclePapers(vehicleIds: string[], docs: Array<{ vehicleId?: string | null; documentType: string }>) {
  const filed = new Set(docs.map((doc) => `${doc.vehicleId}|${doc.documentType}`));
  return vehicleIds.flatMap((vehicleId) => REQUIRED_VEHICLE_PAPERS
    .filter((type) => !filed.has(`${vehicleId}|${type}`))
    .map((documentType) => ({ vehicleId, documentType })));
}

type OwnedVehicles = ReadonlySet<string> | null;

function assertVehicleOwned(vehicleId: string | null | undefined, owned: OwnedVehicles): void {
  if (owned === null) return;
  if (!vehicleId || !owned.has(vehicleId)) throw new ComplianceDocumentNotFoundError();
}

export type ComplianceDocumentListFilters = ComplianceDocumentFilters & {
  status?: ComplianceDocumentStatus;
  issuedFrom?: string;
  issuedTo?: string;
  expiringFrom?: string;
  expiringTo?: string;
};

const EXPORT_HEADERS = [
  "Vehicle",
  "Document Type",
  "Document Name",
  "Licence Number",
  "Issue Date",
  "Expiry Date",
  "Status",
] as const;

/** A vehicle paper checked by auth: at onboarding, or uploaded in the app. */
export type VehiclePaper = {
  documentType: string;
  expiryDate: string;
  documentNumber?: string | null;
  fileUrl?: string | null;
};

const PAPER_NAME: Record<string, string> = {
  vehicle_license: "Vehicle licence",
  roadworthiness_certificate: "Roadworthiness certificate",
  proof_of_ownership: "Proof of ownership",
};

export type CreateComplianceDocumentInput = {
  documentType: string;
  documentName: string;
  documentNumber?: string | null;
  vehicleId?: string | null;
  issueDate?: string | null;
  expiryDate?: string | null;
  reminderDays?: number;
  fileUrl?: string | null;
  fileSize?: number | null;
  notes?: string | null;
};

@Injectable()
export class ComplianceDocumentsUseCase {
  constructor(
    @Inject(COMPLIANCE_DOCUMENT_REPOSITORY)
    private readonly repo: ComplianceDocumentRepository,
    @Inject(ComplianceReminderWindowService)
    private readonly reminderWindow: ComplianceReminderWindowService,
    @Optional() @Inject(VEHICLE_REPOSITORY)
    private readonly vehicles?: Pick<VehicleRepository, "findByIds"> & Partial<Pick<VehicleRepository, "findAll">>,
  ) {}

  /** The vehicle's registration and plate on each row, read in one query. */
  private async withVehicles<T extends StoredComplianceDocument>(tenantId: string, docs: T[]) {
    const ids = [...new Set(docs.map((d) => d.vehicleId).filter((id): id is string => !!id))];
    const vehicles = this.vehicles && ids.length > 0 ? await this.vehicles.findByIds(ids, tenantId) : [];
    const byId = new Map(vehicles.map((v) => [v.id, v]));
    return docs.map((d) => {
      const vehicle = d.vehicleId ? byId.get(d.vehicleId) : undefined;
      return {
        ...d,
        documentNumber: d.documentNumber ?? null,
        vehicleRegistrationNumber: vehicle?.registrationNumber ?? null,
        vehiclePlateNumber: vehicle?.plateNumber ?? null,
      };
    });
  }

  private async findOwned(tenantId: string, id: string, owned: OwnedVehicles): Promise<StoredComplianceDocument> {
    const doc = await this.repo.findById(id, tenantId);
    if (!doc || doc.tenantId !== tenantId) throw new ComplianceDocumentNotFoundError();
    assertVehicleOwned(doc.vehicleId, owned);
    return doc;
  }

  private withStatus(doc: StoredComplianceDocument) {
    return { ...doc, status: computeDocumentStatus(doc, this.reminderWindow.reminderDays) };
  }

  async list(tenantId: string, filters?: ComplianceDocumentListFilters) {
    // Search runs after the vehicles are resolved so a registration matches too.
    const { search, ...repoFilters } = filters ?? {};
    const docs = await this.repo.findAllByTenant(tenantId, repoFilters);
    let withStatus = docs.map((d) => this.withStatus(d));
    if (filters?.status) withStatus = withStatus.filter((d) => d.status === filters.status);

    // Date windows are applied here rather than in SQL because the repository
    // filter is shared with the reminder sweep, which has no use for them.
    withStatus = withStatus.filter(
      (d) =>
        withinWindow(d.issueDate, filters?.issuedFrom, filters?.issuedTo) &&
        withinWindow(d.expiryDate, filters?.expiringFrom, filters?.expiringTo),
    );
    const rows = await this.withVehicles(tenantId, withStatus);
    const query = search?.trim().toLowerCase();
    if (!query) return rows;
    return rows.filter((d) =>
      [d.documentName, d.documentType, d.documentNumber, d.vehicleRegistrationNumber, d.vehiclePlateNumber]
        .some((value) => (value ?? "").toLowerCase().includes(query)),
    );
  }

  async create(tenantId: string, data: CreateComplianceDocumentInput, owned: OwnedVehicles = null) {
    assertVehicleOwned(data.vehicleId, owned);
    const doc: StoredComplianceDocument = {
      id: randomUUID(),
      tenantId,
      vehicleId: data.vehicleId ?? null,
      documentType: data.documentType,
      documentName: data.documentName,
      documentNumber: data.documentNumber?.trim() || null,
      issueDate: data.issueDate ?? null,
      expiryDate: data.expiryDate ?? null,
      reminderDays: data.reminderDays ?? 30,
      fileUrl: data.fileUrl ?? null,
      fileSize: data.fileSize ?? null,
      notes: data.notes ?? null,
      ...CLEARED_REMINDERS,
      supersededAt: null,
      supersededById: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    await this.repo.save(doc);
    return this.withStatus(doc);
  }

  async update(
    tenantId: string,
    id: string,
    data: Partial<Omit<StoredComplianceDocument, "id" | "tenantId" | "createdAt">>,
    owned: OwnedVehicles = null,
  ) {
    const existing = await this.findOwned(tenantId, id, owned);
    if (data.vehicleId !== undefined) assertVehicleOwned(data.vehicleId, owned);
    const updated = { ...existing, ...data, updatedAt: new Date() };
    // A new expiry re-arms the reminder, otherwise a renewed document would
    // never be announced again.
    if (updated.expiryDate !== existing.expiryDate) Object.assign(updated, CLEARED_REMINDERS);
    await this.repo.save(updated);
    return this.withStatus(updated);
  }

  /** The full chain for a vehicle, superseded records included, for audit. */
  async history(tenantId: string, filters?: ComplianceDocumentFilters) {
    const docs = await this.repo.findAllByTenant(tenantId, {
      ...filters,
      includeSuperseded: true,
    });
    return this.withVehicles(tenantId, docs.map((d) => this.withStatus(d)));
  }

  async delete(tenantId: string, id: string, owned: OwnedVehicles = null) {
    await this.findOwned(tenantId, id, owned);
    await this.repo.deleteById(id, tenantId);
  }

  async summary(tenantId: string, filters?: { vehicleIds?: string[] }) {
    const [docs, missingPapers] = await Promise.all([
      this.repo.findAllByTenant(tenantId, filters),
      this.missingPapers(tenantId, filters),
    ]);
    const withStatus = docs.map((d) => this.withStatus(d));
    const valid = withStatus.filter((d) => d.status === "valid").length;
    const expiring = withStatus.filter((d) => d.status === "expiring").length;
    const expired = withStatus.filter((d) => d.status === "expired").length;
    // An expiring document is still in force, so it counts as compliant; a missing paper does not.
    const required = docs.length + missingPapers.length;
    const complianceRate = required > 0 ? Math.round(((valid + expiring) / required) * 100) : 100;
    return { total: docs.length, valid, expiringSoon: expiring, expired, missing: missingPapers.length, complianceRatePercent: complianceRate };
  }

  /** Each required paper a visible vehicle has no document for. */
  async missingPapers(tenantId: string, filters?: { vehicleIds?: string[] }) {
    if (!this.vehicles?.findAll) return [];
    const [docs, vehicles] = await Promise.all([
      this.repo.findAllByTenant(tenantId, filters),
      this.vehicles.findAll({ tenantId }),
    ]);
    const visible = filters?.vehicleIds ? vehicles.filter((v) => filters.vehicleIds!.includes(v.id)) : vehicles;
    const byId = new Map(visible.map((v) => [v.id, v]));
    return missingVehiclePapers([...byId.keys()], docs).map((paper) => {
      const vehicle = byId.get(paper.vehicleId)!;
      return {
        ...paper,
        documentName: PAPER_NAME[paper.documentType],
        vehicleRegistrationNumber: vehicle.registrationNumber || null,
        vehiclePlateNumber: vehicle.plateNumber || null,
      };
    });
  }

  /** Every document type the caller's current documents use, for the type filter. */
  async documentTypes(tenantId: string, filters?: { vehicleIds?: string[] }): Promise<string[]> {
    const docs = await this.repo.findAllByTenant(tenantId, filters);
    return [...new Set(docs.map((d) => d.documentType).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  }

  async updateReminder(tenantId: string, id: string, reminderDays: number, owned: OwnedVehicles = null) {
    return this.update(tenantId, id, { reminderDays }, owned);
  }

  async renew(
    tenantId: string,
    id: string,
    data: { expiryDate?: string; fileUrl?: string; fileSize?: number },
    owned: OwnedVehicles = null,
  ) {
    const existing = await this.findOwned(tenantId, id, owned);
    const newExpiry = data.expiryDate ?? (() => {
      if (!existing.expiryDate) return null;
      const d = new Date(existing.expiryDate);
      d.setFullYear(d.getFullYear() + 1);
      return d.toISOString().slice(0, 10);
    })();
    // A renewal supersedes rather than overwrites. Proving a vehicle was
    // covered on the date of an incident needs the document that was in force
    // then, not only the one in force now.
    const now = new Date();
    const replacement: StoredComplianceDocument = {
      ...existing,
      id: randomUUID(),
      expiryDate: newExpiry,
      fileUrl: data.fileUrl ?? existing.fileUrl,
      fileSize: data.fileSize ?? existing.fileSize,
      ...CLEARED_REMINDERS,
      supersededAt: null,
      supersededById: null,
      createdAt: now,
      updatedAt: now,
    };
    await this.repo.save(replacement);

    await this.repo.save({
      ...existing,
      ...CLEARED_REMINDERS,
      supersededAt: now,
      supersededById: replacement.id,
      updatedAt: now,
    });

    return this.withStatus(replacement);
  }

  /**
   * Files each paper as the vehicle's current document of that type. Idempotent:
   * the same expiry changes nothing, a later one renews, an earlier one is ignored.
   */
  async syncVehiclePapers(tenantId: string, vehicleId: string, papers: VehiclePaper[]): Promise<void> {
    for (const paper of papers) {
      const current = (await this.repo.findAllByTenant(tenantId, { vehicleId, documentType: paper.documentType }))
        .sort((a, b) => (b.expiryDate ?? "").localeCompare(a.expiryDate ?? ""))[0];
      if (!current) {
        await this.create(tenantId, {
          documentType: paper.documentType,
          documentName: PAPER_NAME[paper.documentType] ?? paper.documentType,
          documentNumber: paper.documentNumber ?? null,
          vehicleId,
          expiryDate: paper.expiryDate,
          fileUrl: paper.fileUrl ?? null,
        });
        continue;
      }
      if (current.expiryDate && paper.expiryDate <= current.expiryDate) continue;
      const renewed = await this.renew(tenantId, current.id, { expiryDate: paper.expiryDate, fileUrl: paper.fileUrl ?? undefined });
      if (paper.documentNumber) await this.update(tenantId, renewed.id, { documentNumber: paper.documentNumber });
    }
  }

  async setFileUrl(tenantId: string, id: string, fileUrl: string, fileSize: number | null, owned: OwnedVehicles = null) {
    return this.update(tenantId, id, { fileUrl, fileSize }, owned);
  }

  async export(tenantId: string, filters?: ComplianceDocumentListFilters): Promise<string> {
    const docs = await this.list(tenantId, filters);
    return toCsv(
      docs.map((doc) => ({
        "Vehicle": doc.vehicleRegistrationNumber ?? "",
        "Document Type": humanize(doc.documentType),
        "Document Name": doc.documentName,
        "Licence Number": doc.documentNumber ?? "",
        "Issue Date": exportDate(doc.issueDate),
        "Expiry Date": exportDate(doc.expiryDate),
        "Status": humanize(doc.status),
      })),
      EXPORT_HEADERS,
    );
  }
}

function withinWindow(value: string | null, from?: string, to?: string): boolean {
  if (!from && !to) return true;
  if (!value) return false;
  const at = Date.parse(value);
  if (!Number.isFinite(at)) return false;
  if (from && at < Date.parse(from)) return false;
  if (to && at > Date.parse(to)) return false;
  return true;
}
