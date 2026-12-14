import { describe, expect, it } from 'vitest';
import { deviceApprovalAlert } from '@auth/device-partner/application/device-approval-alerts.service';

const model = (i: number) => ({ id: `m${i}`, manufacturer: 'Teltonika', model: `FMB${i}`, companyName: 'Acme Devices', newVersion: null });

describe('deviceApprovalAlert', () => {
  it('names a single waiting model', () => {
    const alert = deviceApprovalAlert([model(1)]);
    expect(alert.alertType).toBe('device_approvals');
    expect(alert.subject).toBe('A device model is waiting for approval');
    expect(alert.body).toContain('- Acme Devices: Teltonika FMB1');
  });

  it('groups a burst into one alert and caps the list', () => {
    const alert = deviceApprovalAlert(Array.from({ length: 23 }, (_, i) => model(i)));
    expect(alert.subject).toBe('23 device models are waiting for approval');
    expect(alert.body.match(/^- Acme/gm)).toHaveLength(20);
    expect(alert.body).toContain('- and 3 more');
    expect(alert.context).toMatchObject({ count: 23, path: '/devices?tab=model-approval' });
  });
});

describe('wiring notes', () => {
  it('keep line breaks so the install guide marker survives', async () => {
    const { notes } = await import('@auth/device-partner/application/partner-portal.use-cases');
    expect(notes('wiringNotes', 'Red to 12V,   black.\r\n\n\n\n--- Installation guide ---\n  Mount it.', 1, 4000))
      .toBe('Red to 12V, black.\n\n--- Installation guide ---\nMount it.');
  });
});
