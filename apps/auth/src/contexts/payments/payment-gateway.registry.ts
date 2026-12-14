import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  PAYMENT_GATEWAYS,
  type PaymentCallback,
  type PaymentGateway,
} from './payment-gateway.port';

/**
 * Decides which provider sent a callback to the shared endpoint, by signature only: headers and
 * source addresses are client-settable behind Kong. The signature header only orders which
 * adapter is tried first, so a forged or absent one costs an extra HMAC and changes no outcome.
 */
@Injectable()
export class PaymentGatewayRegistry {
  private readonly logger = new Logger(PaymentGatewayRegistry.name);

  constructor(
    @Inject(PAYMENT_GATEWAYS) private readonly gateways: readonly PaymentGateway[],
  ) {}

  configured(): readonly PaymentGateway[] {
    return this.gateways.filter((gateway) => gateway.isConfigured());
  }

  /** Returns null when no configured provider claims the callback. */
  identify(
    rawBody: string | Buffer,
    headers: Record<string, string | string[] | undefined>,
  ): PaymentGateway | null {
    const candidates = this.orderByHeaderHint(headers);

    for (const gateway of candidates) {
      const signature = headerValue(headers, gateway.signatureHeader);
      if (!signature) continue;
      if (gateway.verifyCallbackSignature(rawBody, signature)) return gateway;
    }

    return null;
  }

  parse(
    rawBody: string | Buffer,
    headers: Record<string, string | string[] | undefined>,
    body: Record<string, unknown>,
  ): PaymentCallback | null {
    const gateway = this.identify(rawBody, headers);
    if (!gateway) {
      // Deliberately does not say which provider was expected. A caller probing
      // this endpoint learns nothing about what is configured.
      this.logger.warn('payment_callback_unidentified');
      return null;
    }
    return gateway.parseCallback(body);
  }

  /** The provider whose header is present is tried first; the rest still follow. */
  private orderByHeaderHint(
    headers: Record<string, string | string[] | undefined>,
  ): readonly PaymentGateway[] {
    const configured = this.configured();
    const hinted = configured.filter((gateway) => headerValue(headers, gateway.signatureHeader));
    const rest = configured.filter((gateway) => !hinted.includes(gateway));
    return [...hinted, ...rest];
  }
}

function headerValue(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | undefined {
  const raw = headers[name] ?? headers[name.toLowerCase()];
  return Array.isArray(raw) ? raw[0] : raw;
}
