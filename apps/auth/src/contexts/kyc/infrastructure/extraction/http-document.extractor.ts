import { Inject, Injectable, Logger } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { type ServiceCaller, createServiceCaller } from '@shared/identity';
import {
  EXTRACTION_FIELDS,
  type DocumentExtraction,
  type DocumentExtractor,
  type DocumentToExtract,
  type ExtractedField,
  type ExtractionField,
} from '../../domain/document-extraction';

const REQUEST_TIMEOUT_MS = 60_000;

/**
 * The self-hosted PaddleOCR service.
 *
 * Self-hosted rather than a cloud vendor because the documents are CAC
 * certificates, government IDs and utility bills: keeping them inside our own
 * infrastructure is the point, not a cost saving.
 *
 * The extractor accepts only a projected service-account token whose audience
 * is `doc-extractor` and whose subject is this service, and it has no
 * shared-secret mode. The token is read through `ServiceCaller`, which also
 * picks up kubelet rotation and provides the outside-cluster development
 * fallback; a static secret would be the one credential nobody rotates.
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

    // No identity means the extractor would refuse the call, so it is not made:
    // a 401 at the other end is the same outcome with a wasted round trip.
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

      if (!response.ok) return this.empty(document, this.reasonFor(response));
      return this.parse(document, await response.json());
    } catch {
      // The message is deliberately not carried: a fetch error can quote the
      // request, and the request is somebody's identity document.
      return this.empty(document, 'request failed');
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * What to record about a refusal.
   *
   * Only the status class matters to a reader of the trail; the retry hint is
   * the receiver's own instruction and says nothing about the document.
   */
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

  private empty(document: DocumentToExtract, reason: string): DocumentExtraction {
    // The document id is an internal row key, not an identity number: it is
    // what makes this line traceable and it names no person.
    this.logger.warn(
      `document_extraction_unavailable:${document.documentId}:${reason}`,
    );
    return {
      documentId: document.documentId,
      documentType: document.documentType,
      fields: [],
      engine: 'none',
      engineVersion: reason,
      extractedAt: new Date(),
    };
  }
}
