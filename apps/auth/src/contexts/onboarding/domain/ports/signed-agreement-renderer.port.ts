export const SIGNED_AGREEMENT_RENDERER = Symbol('SIGNED_AGREEMENT_RENDERER');

export type SignedAgreement = {
  title: string;
  body: string;
  templateVersion: string;
  templateHash: string;
  organizationName: string;
  applicationReference: string;
  signerName: string;
  signedAt: Date;
  ipAddress: string | null;
  signature: { bytes: Buffer; mimeType: string };
};

/** Renders the agreement and the signature into one readable file; the stored image and template row are the evidence. */
export interface SignedAgreementRenderer {
  render(agreement: SignedAgreement): Promise<Buffer>;
}
