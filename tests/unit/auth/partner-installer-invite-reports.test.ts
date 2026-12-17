import { NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { PartnerPortalUseCases } from '@auth/device-partner/application/partner-portal.use-cases';
import { partnerInstallerFields } from '@auth/device-partner/domain/kyc';
import { ManageInstallersUseCases } from '@auth/installation/application/use-cases/manage-installers.use-cases';
import { ratingAfterReports, type InstallerReports, type InstallerReportView } from '@auth/installation/domain/ports/installer-reports.port';
import { mapped } from '../../../apps/auth/src/device-partner-http';

const report = (id: string, partnerId: string): InstallerReportView => ({
  id, installerId: `i-${id}`, partnerId, reason: 'late', details: null, reportedBy: { id: 'a1', email: 'admin@fonu.test', role: 'PLATFORM_ADMIN' },
  createdAt: new Date('2026-12-10T10:00:00Z'), installerName: 'Ada Obi', installerCode: 'INS-0001', partnerName: 'Arne', acknowledgedAt: null, acknowledgedBy: null,
});

function portal(options: { reports?: InstallerReportView[] } = {}) {
  const reports = options.reports ?? [];
  const store: InstallerReports = {
    add: async () => undefined,
    list: async (f) => {
      const items = reports.filter((r) => (!f.id || r.id === f.id) && (!f.partnerId || r.partnerId === f.partnerId));
      return { items, total: items.length };
    },
    acknowledge: async (id, partnerId, by, at) => {
      const found = reports.find((r) => r.id === id && r.partnerId === partnerId);
      if (found && !found.acknowledgedAt) Object.assign(found, { acknowledgedAt: at, acknowledgedBy: by });
      return !!found;
    },
  };
  const installers = new ManageInstallersUseCases(...(Array(15).fill(undefined) as ConstructorParameters<typeof ManageInstallersUseCases>));
  Object.assign(installers, { reports: store });
  const invite = vi.spyOn(installers, 'inviteForPartner').mockResolvedValue({ id: 'new-1', capabilities: [] } as never);
  const repo = { kyc: async () => ({ subjectType: 'installer', subjectId: 'new-1', status: 'not_started', fields: {} }), saveKyc: vi.fn(async () => undefined) };
  const args = Array(18).fill(undefined) as ConstructorParameters<typeof PartnerPortalUseCases>;
  args[0] = repo as never;
  args[6] = installers as never;
  const uc = new PartnerPortalUseCases(...args);
  vi.spyOn(uc as never, 'caller').mockResolvedValue({ partner: { id: 'p1' }, userId: 'u1', email: 'dp@arne.test' } as never);
  return { uc, invite, repo };
}

describe('partner acknowledging installer reports', () => {
  it('records who acknowledged and when, keeping the first acknowledgement', async () => {
    const { uc } = portal({ reports: [report('r1', 'p1')] });
    const first = await uc.acknowledgeInstallerReport('t', 'r1');
    expect(first).toMatchObject({ id: 'r1', acknowledgedBy: 'u1', acknowledgedAt: expect.any(Date) });
    const again = await uc.acknowledgeInstallerReport('t', 'r1');
    expect(again?.acknowledgedAt).toBe(first?.acknowledgedAt);
  });

  it("answers not found for another partner's report or an unknown one", async () => {
    const { uc } = portal({ reports: [report('r2', 'p2')] });
    await expect(mapped(() => uc.acknowledgeInstallerReport('t', 'r2'))).rejects.toBeInstanceOf(NotFoundException);
    await expect(mapped(() => uc.acknowledgeInstallerReport('t', 'nope'))).rejects.toBeInstanceOf(NotFoundException);
  });

  it('lowers the rating by half a star per report, never below 1', () => {
    expect(ratingAfterReports(4.6, 1)).toBe(4.1);
    expect(ratingAfterReports(1.4, 3)).toBe(1);
    expect(ratingAfterReports(null, 2)).toBeNull();
  });
});

describe('partner adding an installer with a schedule', () => {
  const VALID = {
    firstName: 'Ada', middleName: 'Ngozi', lastName: 'Obi', email: 'ada@arne.test', phoneNumber: '08031234567',
    capabilities: ['tracker_installation_wiring'], workingDays: ['mon', 'tue'], timeSlots: ['08:00-10:00'],
  };

  it('needs capabilities, working days and hours from the installer KYC lists', () => {
    expect(partnerInstallerFields(VALID)).toEqual({
      capabilities: ['tracker_installation_wiring'], workingDays: ['mon', 'tue'], timeSlots: ['08:00-10:00'], middleName: 'Ngozi',
    });
    expect(() => partnerInstallerFields({ ...VALID, workingDays: undefined })).toThrow('workingDays must be a non-empty list');
    expect(() => partnerInstallerFields({ ...VALID, timeSlots: ['08:00 - 10:00'] })).toThrow('Unknown timeSlots');
    expect(() => partnerInstallerFields({ ...VALID, capabilities: ['juggling'] })).toThrow('Unknown capabilities');
  });

  it('stores the schedule as KYC answers, and sends no invite when it is invalid', async () => {
    const { uc, invite, repo } = portal();
    const view = await uc.inviteInstaller('t', VALID);
    expect(invite).toHaveBeenCalledWith(expect.anything(), 'p1', VALID, ['tracker_installation_wiring']);
    expect(repo.saveKyc).toHaveBeenCalledWith(expect.objectContaining({
      status: 'not_started', fields: { capabilities: ['tracker_installation_wiring'], workingDays: ['mon', 'tue'], timeSlots: ['08:00-10:00'], middleName: 'Ngozi' },
    }));
    expect(view).toMatchObject({ workingDays: ['mon', 'tue'], timeSlots: ['08:00-10:00'] });

    invite.mockClear();
    await expect(uc.inviteInstaller('t', { ...VALID, workingDays: ['someday'] })).rejects.toThrow('Unknown workingDays');
    expect(invite).not.toHaveBeenCalled();
  });
});
