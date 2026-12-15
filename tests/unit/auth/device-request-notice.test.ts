import { describe, expect, it } from 'vitest';
import { renderTemplate } from '@shared/mailer';
import { deviceRequestNoticeMessage, requestsForPartner, type WaitingDeviceRequest } from '@auth/device-partner/domain/device-request-notice';
import { deviceRequestReadyToBook, deviceRequestReceipt } from '../../../apps/auth/src/device-request-receipts.service';

const request = (overrides: Partial<WaitingDeviceRequest> = {}): WaitingDeviceRequest => ({
  id: 'r1', referenceNumber: 'DVR-598241', requester: 'Acme Logistics', quantity: 2, manufacturer: 'CNCOTE', model: 'TK003',
  pickupLocationName: null, stockModelId: null, createdAt: new Date('2026-12-15T16:11:48Z'), ...overrides,
});

describe('device requests for a partner', () => {
  const stocked = [{ catalogId: 'cat-1', manufacturer: 'Cncote', model: 'tk003 ' }];

  it('matches the reviewed catalog model, then manufacturer and model', () => {
    const byCatalog = request({ id: 'a', manufacturer: 'Other', model: 'X1', stockModelId: 'cat-1' });
    const byName = request({ id: 'b' });
    const neither = request({ id: 'c', manufacturer: 'Teltonika', model: 'FMB920', stockModelId: 'cat-2' });
    const unpicked = request({ id: 'd', manufacturer: null, model: null });
    expect(requestsForPartner([byCatalog, byName, neither, unpicked], stocked).map((r) => r.id)).toEqual(['a', 'b']);
  });

  it('skips partners with no stocked model', () => {
    expect(requestsForPartner([request()], [])).toEqual([]);
  });

  it('says what was asked for, by whom and where it is collected', () => {
    expect(deviceRequestNoticeMessage(request({ pickupLocationName: 'Ikeja store' })))
      .toBe('2 × CNCOTE TK003 for Acme Logistics, pickup Ikeja store');
    expect(deviceRequestNoticeMessage(request({ quantity: 1, manufacturer: null, model: null }))).toBe('1 device for Acme Logistics');
  });
});

describe('deviceRequestReceipt', () => {
  const base = { id: 'r7', referenceNumber: 'DVR-100007', requester: 'Acme', requestingEmail: 'ops@acme.test', quantity: 2,
    manufacturer: 'CNCOTE', model: 'TK003', pickupLocationName: null as string | null };

  it('tells the requester what was received and what happens next', () => {
    const mail = deviceRequestReceipt({ ...base, pickupLocationName: 'Ikeja <Store>' });
    expect(mail.to).toBe('ops@acme.test');
    expect(mail.subject).toBe("We've received your device request DVR-100007");
    expect(mail.dedupeKey).toBe('device_request_received:r7');
    const html = renderTemplate(mail.template, mail.variables);
    expect(html).toContain('<strong>Reference:</strong> DVR-100007');
    expect(html).toContain('<strong>Devices:</strong> 2 × CNCOTE TK003');
    expect(html).toContain('<strong>Pickup point:</strong> Ikeja &#60;Store&#62;');
    expect(html).toContain("We'll email you when it's approved and ready to book installation.");
    expect(html).not.toContain('{{');
  });

  it('leaves out the pickup point when there is none', () => {
    const mail = deviceRequestReceipt(base);
    expect(renderTemplate(mail.template, mail.variables)).not.toContain('Pickup point');
  });
});

describe('deviceRequestReadyToBook', () => {
  it('asks the requester to choose an installation date, linking to the request', () => {
    const mail = deviceRequestReadyToBook({ id: 'r7', referenceNumber: 'DVR-100007', requester: 'Acme', requestingEmail: 'ops@acme.test',
      quantity: 1, manufacturer: 'CNCOTE', model: 'TK003', pickupLocationName: null }, 'https://dev.fleetpro.truckmoov.com');
    expect(mail.subject).toBe('Choose an installation date for DVR-100007');
    expect(mail.dedupeKey).toBe('device_request_ready_to_book:r7');
    const html = renderTemplate(mail.template, mail.variables);
    expect(html).toContain('https://dev.fleetpro.truckmoov.com/devices/requests?request=r7');
    expect(html).toContain('Choose installation date');
    expect(html).not.toContain('{{');
  });
});
