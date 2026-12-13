import { describe, expect, it } from 'vitest';
import { notificationSignature } from '@shared/eventbus';

describe('notificationSignature', () => {
  it('matches the Go service for the same event', () => {
    const envelope = {
      id: 'e-1',
      type: 'notification.send',
      version: 1,
      occurred_at: '2026-01-01T00:00:00.000Z',
      tenant_id: 't-1',
      data: { channel: 'email', recipient: 'a@b.ng', notification_type: 'x', content: 'héllo\nworld' },
    };
    expect(notificationSignature('s3cret', envelope)).toBe(
      '86d53a146b6c9c852f1892c48c8025774978cf0fbeebdba34b79eaa6465c50ef',
    );
  });

  it('changes when the tenant changes', () => {
    const base = { id: 'e', type: 't', version: 1, occurred_at: '', tenant_id: 'a', data: { content: 'x' } };
    expect(notificationSignature('k', base)).not.toBe(notificationSignature('k', { ...base, tenant_id: 'b' }));
  });

  // Same vectors as TestSignatureVectorsMatchTypeScript in services-go.
  const vector = (attachments?: unknown) => ({
    id: 'evt-1',
    type: 'notification.send',
    version: 1,
    occurred_at: '',
    tenant_id: '00000000-0000-0000-0000-000000000000',
    data: {
      channel: 'email',
      recipient: 'ops@carrier.ng',
      notification_type: 'invoice',
      content: 'Your invoice\n\n<p>Paid</p>',
      ...(attachments !== undefined && { attachments }),
    },
  });
  const attachment = { filename: 'Invoice-INV-1.pdf', content_type: 'application/pdf', content_base64: 'JVBERi0xLjQK' };

  it('signs an event without attachments exactly as before', () => {
    expect(notificationSignature('test-signing-secret', vector())).toBe(
      '8be44211d3ca54c31113f1cf0eb3cdf1991b5b7d8d4b2794fce60210b97ed694',
    );
    expect(notificationSignature('test-signing-secret', vector([]))).toBe(
      '8be44211d3ca54c31113f1cf0eb3cdf1991b5b7d8d4b2794fce60210b97ed694',
    );
  });

  it('covers the attachments, matching the Go service', () => {
    expect(notificationSignature('test-signing-secret', vector([attachment]))).toBe(
      '793e7cd25989173d2a955cadb85ff544e39724bf9a12a34ebea8d12452d6b12f',
    );
    expect(notificationSignature('test-signing-secret', vector([{ ...attachment, content_base64: 'AAAA' }]))).not.toBe(
      '793e7cd25989173d2a955cadb85ff544e39724bf9a12a34ebea8d12452d6b12f',
    );
  });

  it('covers the dedupe key, matching the Go service', () => {
    const event = vector();
    const keyed = { ...event, data: { ...event.data, dedupe_key: 'invoice:INV-1' } };
    expect(notificationSignature('test-signing-secret', keyed)).toBe(
      'd374580b59fb4561101197ffa6aa0661e1d2d994568d4733a0e3b0be2364b995',
    );
  });

  it('covers the image url, matching the Go service', () => {
    const event = {
      ...vector(),
      data: {
        channel: 'whatsapp',
        recipient: '+2347014452219',
        notification_type: 'installer_en_route',
        content: 'TruckMoov: Ada is on the way.',
        image_url: 'https://storage.example/photo.jpg?sig=1',
      },
    };
    expect(notificationSignature('test-signing-secret', event)).toBe(
      'c4b7fc4563aae12cf0a1bdb550641da7436b64feb3d528f7f333ae8f48178a8e',
    );
  });
});
