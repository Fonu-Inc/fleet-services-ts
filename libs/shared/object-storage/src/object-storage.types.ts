export type ObjectStorageConfig = {
  provider: string;
  region: string;
  endpoint: string;
  bucket: string;
  publicBucket?: string;
  accessKey: string;
  secretKey: string;
  forcePathStyle: boolean;
  publicBaseUrl?: string;
  prefix?: string;
};

export type PutObjectInput = {
  key: string;
  body: Buffer | Uint8Array | string;
  contentType?: string;
  visibility?: "private" | "public";
  /** Who the upload is for, for the platform cost log. Without it the upload is logged as Fonu's. */
  usage?: ObjectUploadUsage;
};

export type ObjectUploadUsage = {
  tenantId: string | null;
  objectKind: string;
  actorId?: string | null;
};

export type ObjectUpload = {
  key: string;
  bytes: number;
  contentType: string | null;
  visibility: "private" | "public";
  provider: string;
  tenantId: string | null;
  objectKind: string;
  actorId: string | null;
  uploadedAt: Date;
};

/** Told of every completed upload. Must not throw into the upload. */
export interface ObjectUploadSink {
  uploaded(upload: ObjectUpload): Promise<void>;
}

export const OBJECT_UPLOAD_SINK = Symbol("OBJECT_UPLOAD_SINK");

export type GetObjectUrlInput = {
  key: string;
  expiresIn?: number;
  /** Force the response type, e.g. application/pdf so a browser previews it. */
  responseContentType?: string;
  /** `inline` to preview, `attachment` to download. */
  responseContentDisposition?: string;
};

export type PutObjectUrlInput = {
  key: string;
  contentType?: string;
  expiresIn?: number;
};
