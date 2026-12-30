export { CryptoModule } from "./crypto.module";
export {
  SecretCipherService,
  SecretCipherNotConfiguredError,
  previewOf,
} from "./secret-cipher.service";
export type { StoredSecret } from "./secret-cipher.service";

export {
  DocumentDecryptionError,
  decryptDocument,
  documentKeyId,
  encryptDocument,
  isEncryptedDocument,
  parseDocumentKeyRing,
  signFileLink,
  verifyFileLink,
} from "./document-envelope";
export type { DocumentKeyRing, FileLinkClaims } from "./document-envelope";
