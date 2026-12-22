import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import {
  DeleteObjectCommand,
  ListObjectsV2Command,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
  type PutObjectCommandInput,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { AppConfigService } from "@shared/config";
import {
  OBJECT_UPLOAD_SINK,
  type GetObjectUrlInput,
  type ObjectStorageConfig,
  type ObjectUploadSink,
  type PutObjectInput,
  type PutObjectUrlInput,
} from "./object-storage.types";

type Visibility = "private" | "public";

@Injectable()
export class ObjectStorageService {
  private readonly client: S3Client;
  private readonly config: ObjectStorageConfig;
  private readonly logger = new Logger(ObjectStorageService.name);

  constructor(
    @Inject(AppConfigService) appConfig: AppConfigService,
    @Optional() @Inject(OBJECT_UPLOAD_SINK) private readonly uploadSink: ObjectUploadSink | null = null,
  ) {
    this.config = appConfig.objectStorage;
    this.client = new S3Client({
      region: this.config.region,
      endpoint: this.config.endpoint,
      forcePathStyle: this.config.forcePathStyle,
      credentials: {
        accessKeyId: this.config.accessKey,
        secretAccessKey: this.config.secretKey,
      },
    });
  }

  async totalBytesUnder(prefix: string, visibility: Visibility = "private"): Promise<number> {
    let total = 0;
    for await (const object of this.listObjects(prefix, visibility)) total += object.Size ?? 0;
    return total;
  }

  /** Keys without the configured root. */
  async listKeys(prefix: string, visibility: Visibility = "private"): Promise<string[]> {
    const root = this.buildKey("");
    const keys: string[] = [];
    for await (const object of this.listObjects(prefix, visibility)) {
      if (object.Key) keys.push(object.Key.startsWith(root) ? object.Key.slice(root.length) : object.Key);
    }
    return keys;
  }

  // Pages past the thousand-key limit, so a listing is never silently truncated.
  private async *listObjects(prefix: string, visibility: Visibility) {
    const bucket = this.resolveBucket(visibility);
    let continuationToken: string | undefined;
    do {
      const page = await this.client.send(
        new ListObjectsV2Command({ Bucket: bucket, Prefix: this.buildKey(prefix), ContinuationToken: continuationToken }),
      );
      yield* page.Contents ?? [];
      continuationToken = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (continuationToken);
  }

  /** Deleting an object that is already gone is not an error. */
  async deleteObject(key: string, visibility: Visibility = "private"): Promise<void> {
    await this.client.send(
      new DeleteObjectCommand({
        Bucket: this.resolveBucket(visibility),
        Key: this.buildKey(key),
      }),
    );
  }

  // Buffered: documents are already size-bounded at upload.
  async getObject(key: string, visibility: Visibility = "private"): Promise<Buffer> {
    const response = await this.client.send(
      new GetObjectCommand({
        Bucket: this.resolveBucket(visibility),
        Key: this.buildKey(key),
      }),
    );

    const body = response.Body;
    if (!body) throw new Error(`Object ${key} has no content`);

    return Buffer.from(await body.transformToByteArray());
  }

  async putObject(input: PutObjectInput): Promise<string> {
    const objectKey = this.buildKey(input.key);
    const visibility = input.visibility ?? "private";
    const command: PutObjectCommandInput = {
      Bucket: this.resolveBucket(visibility),
      Key: objectKey,
      Body: input.body,
    };

    if (input.contentType) command.ContentType = input.contentType;
    // Readable at its stable URL even when the bucket relies on object ACLs.
    if (visibility === "public") command.ACL = "public-read";

    await this.client.send(new PutObjectCommand(command));
    this.reportUpload(input, objectKey, visibility);

    return objectKey;
  }

  private reportUpload(input: PutObjectInput, objectKey: string, visibility: Visibility): void {
    if (!this.uploadSink) return;
    const bytes = typeof input.body === "string" ? Buffer.byteLength(input.body) : input.body.byteLength;
    const upload = {
      key: objectKey,
      bytes,
      contentType: input.contentType ?? null,
      visibility,
      provider: this.config.provider,
      tenantId: input.usage?.tenantId ?? null,
      objectKind: input.usage?.objectKind ?? objectKindOf(input.key),
      actorId: input.usage?.actorId ?? null,
      uploadedAt: new Date(),
    };
    void this.uploadSink.uploaded(upload).catch((error: unknown) =>
      this.logger.warn(`object_upload_report_failed:${objectKey}:${error instanceof Error ? error.message : String(error)}`),
    );
  }

  async createPresignedUploadUrl(input: PutObjectUrlInput): Promise<string> {
    const command = new PutObjectCommand({
      Bucket: this.config.bucket,
      Key: this.buildKey(input.key),
      ContentType: input.contentType,
    });

    return getSignedUrl(this.client, command, {
      expiresIn: input.expiresIn ?? 900,
    });
  }

  async createPresignedDownloadUrl(input: GetObjectUrlInput): Promise<string> {
    const command = new GetObjectCommand({
      Bucket: this.config.bucket,
      Key: this.buildKey(input.key),
      ResponseContentType: input.responseContentType,
      ResponseContentDisposition: input.responseContentDisposition,
    });

    return getSignedUrl(this.client, command, {
      expiresIn: input.expiresIn ?? 900,
    });
  }

  publicUrl(key: string): string | null {
    if (!this.config.publicBaseUrl) return null;
    const baseUrl = this.config.publicBaseUrl.replace(/\/+$/, "");
    return `${baseUrl}/${this.buildKey(key)}`;
  }

  hasPublicBaseUrl(): boolean {
    return Boolean(this.config.publicBaseUrl);
  }

  private buildKey(key: string): string {
    const normalizedKey = key.replace(/^\/+/, "");
    const prefix = (this.config.prefix ?? "").replace(/^\/+|\/+$/g, "");

    return prefix ? `${prefix}/${normalizedKey}` : normalizedKey;
  }

  private resolveBucket(visibility: Visibility = "private"): string {
    return visibility === "public" ? this.config.publicBucket || this.config.bucket : this.config.bucket;
  }
}

/** The first two key segments, e.g. "auth/kyc" or "system/device-partners". */
function objectKindOf(key: string): string {
  return key.replace(/^\/+/, "").split("/").slice(0, 2).join("/");
}
