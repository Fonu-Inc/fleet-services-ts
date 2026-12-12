import { Inject, Injectable, Logger } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { type ServiceCaller, createServiceCaller } from '@shared/identity';
import {
  EXTRACTION_FIELDS,
  type DocumentExtraction,
  type DocumentExtractionOutcome,
  type DocumentExtractor,
  type DocumentToExtract,
  type ExtractedField,
  type ExtractionField,
} from '../../domain/document-extraction';

// Kong cuts requests at 30 s; this plus the 10 s registry call must fit under it.
const REQUEST_TIMEOUT_MS = 15_000;

/**
 * The self-hosted PaddleOCR service.
 *
 * Self-hosted rather than a cloud vendor because the documents are CAC
 * certificates, government IDs and utility bills: keeping them inside our own
 * infrastructure is the point, not a cost saving.
 *
 * Only a projected doc-extractor token is accepted, so there is no static secret to rotate.
 *
 * An unreachable service returns an empty extraction rather than throwing. An
 * extraction can only contradict a registry answer or support one, so its
 * absence must leave a decision exactly where it would have been without it.
 */
@Injectable()
export class HttpDocumentExtractor implements DocumentExtractor {
  private readonly logger = new Logger(HttpDocumentExtractor.name);
  private readonly caller: ServiceCaller;

  constructor(
    @Inject(AppConfigService) private readonly config: AppConfigService,
  ) {
    this.caller = createServiceCaller(config, 'auth');
  }

  async extract(document: DocumentToExtract): Promise<DocumentExtraction> {
    const { serviceUrl } = this.config.documentExtraction;
    if (!serviceUrl) return this.empty(document, 'not configured');

    // No identity: the extractor would refuse, so skip the round trip.
    const authHeaders = this.caller.headers('doc-extractor');
    if (!authHeaders) return this.empty(document, 'no service identity');

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    try {
      const response = await fetch(
        `${serviceUrl.replace(/\/+$/, '')}/extract`,
        {
          method: 'POST',
          signal: controller.signal,
          headers: {
            'content-type': 'application/json',
            ...authHeaders,
          },
          body: JSON.stringify({
            documentId: document.documentId,
            documentType: document.documentType,
            mimeType: document.mimeType,
            contentBase64: document.bytes.toString('base64'),
          }),
        },
      );

      if (!response.ok) {
        return this.empty(document, this.reasonFor(response), this.outcomeFor(response));
      }
      return this.parse(document, await response.json());
    } catch {
      // The message is not carried: a fetch error can quote the request, which carries an ID.
      return this.empty(document, 'request failed');
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * A refusal of this document is final; a refusal of the request or an outage is not.
   * 404 and 408 are ours: the document travels in the body, so a 404 is a wrong serviceUrl.
   */
  private outcomeFor(response: Response): DocumentExtractionOutcome {
    if ([401, 403, 404, 408, 429].includes(response.status)) return 'unavailable';
    return response.status >= 500 ? 'unavailable' : 'rejected';
  }

  /** Only the status class matters; the retry hint says nothing about the document. */
  private reasonFor(response: Response): string {
    if (response.status === 401 || response.status === 403) {
      return 'not authorised';
    }
    if (response.status === 503) {
      const retryAfter = response.headers.get('retry-after');
      return retryAfter ? `try later, retry after ${retryAfter}` : 'try later';
    }
    return `responded ${response.status}`;
  }

  private parse(document: DocumentToExtract, body: unknown): DocumentExtraction {
    const payload = (body ?? {}) as {
      engine?: unknown;
      engineVersion?: unknown;
      fields?: unknown;
    };

    const fields = Array.isArray(payload.fields)
      ? payload.fields.flatMap((entry) => this.parseField(entry))
      : [];

    return {
      documentId: document.documentId,
      documentType: document.documentType,
      outcome: 'extracted',
      fields,
      engine: typeof payload.engine === 'string' ? payload.engine : 'unknown',
      engineVersion:
        typeof payload.engineVersion === 'string'
          ? payload.engineVersion
          : 'unknown',
      extractedAt: new Date(),
    };
  }

  private parseField(entry: unknown): ExtractedField[] {
    const candidate = (entry ?? {}) as {
      field?: unknown;
      value?: unknown;
      confidence?: unknown;
    };

    // A field name this service does not recognise is dropped rather than
    // carried: the decision logic matches on the known set, and an unknown
    // name would sit in the record looking like evidence of something.
    if (
      typeof candidate.field !== 'string' ||
      !(EXTRACTION_FIELDS as readonly string[]).includes(candidate.field)
    ) {
      return [];
    }

    const confidence =
      typeof candidate.confidence === 'number' &&
      Number.isFinite(candidate.confidence)
        ? Math.min(Math.max(candidate.confidence, 0), 1)
        : 0;

    return [
      {
        field: candidate.field as ExtractionField,
        value: typeof candidate.value === 'string' ? candidate.value : null,
        confidence,
      },
    ];
  }

  private empty(
    document: DocumentToExtract,
    reason: string,
    outcome: DocumentExtractionOutcome = 'unavailable',
  ): DocumentExtraction {
    // Internal row key, not an identity number.
    this.logger.warn(
      `document_extraction_unavailable:${document.documentId}:${reason}`,
    );
    return {
      documentId: document.documentId,
      documentType: document.documentType,
      outcome,
      fields: [],
      engine: 'none',
      engineVersion: reason,
      extractedAt: new Date(),
    };
  }
}
