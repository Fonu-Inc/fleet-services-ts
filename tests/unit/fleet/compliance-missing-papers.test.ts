import { describe, expect, it } from "vitest";
import { ComplianceDocumentsUseCase, missingVehiclePapers } from "../../../apps/fleet/src/compliance-documents.use-case";

describe("missing vehicle papers", () => {
  it("counts each required paper a vehicle has no document for", () => {
    expect(missingVehiclePapers(["v1", "v2"], [{ vehicleId: "v1", documentType: "vehicle_license" }])).toEqual([
      { vehicleId: "v1", documentType: "roadworthiness_certificate" },
      { vehicleId: "v2", documentType: "vehicle_license" },
      { vehicleId: "v2", documentType: "roadworthiness_certificate" },
    ]);
  });

  it("lists an owner operator's missing papers in the summary and stops calling it fully compliant", async () => {
    const vehicle = (id: string) => ({ id, registrationNumber: `REG-${id}`, plateNumber: `APP${id}` });
    const useCase = new ComplianceDocumentsUseCase(
      { findAllByTenant: async () => [] } as never,
      { reminderDays: 30 } as never,
      { findByIds: async () => [], findAll: async () => [vehicle("1"), vehicle("2")] } as never,
    );
    expect(await useCase.summary("t1", { vehicleIds: ["1"] })).toMatchObject({ total: 0, missing: 2, complianceRatePercent: 0 });
    expect(await useCase.missingPapers("t1", { vehicleIds: ["1"] })).toEqual([
      { vehicleId: "1", documentType: "vehicle_license", documentName: "Vehicle licence", vehicleRegistrationNumber: "REG-1", vehiclePlateNumber: "APP1" },
      { vehicleId: "1", documentType: "roadworthiness_certificate", documentName: "Roadworthiness certificate", vehicleRegistrationNumber: "REG-1", vehiclePlateNumber: "APP1" },
    ]);
  });
});
