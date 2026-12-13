import { Controller, Get, Inject, Logger, NotFoundException, Param, Res, StreamableFile } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { Public } from '@shared/rbac';
import { EncryptedDocumentStore } from './encrypted-document-store';

/**
 * Serves an encrypted identity file to whoever holds a link the API signed.
 * The link is the authorisation, as a presigned bucket URL was before, so
 * `<img>` and new tabs keep working without a bearer token.
 */
@Controller('files')
@Public()
@ApiExcludeController()
export class FileLinksController {
  private readonly logger = new Logger(FileLinksController.name);

  constructor(@Inject(EncryptedDocumentStore) private readonly store: EncryptedDocumentStore) {}

  @Get(':token')
  async read(@Param('token') token: string, @Res({ passthrough: true }) res: { set: (headers: Record<string, string>) => unknown }): Promise<StreamableFile> {
    const claims = this.store.verifyLink(token);
    if (!claims) throw new NotFoundException();
    let bytes: Buffer;
    try {
      bytes = await this.store.getObject(claims.key);
    } catch (error) {
      // Only the class: the message can carry the object key.
      this.logger.warn(`file_link_read_failed:${error instanceof Error ? error.name : 'unknown'}`);
      throw new NotFoundException();
    }
    res.set({
      'Content-Type': claims.type ?? 'application/octet-stream',
      'Content-Disposition': claims.disposition ?? 'inline',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    return new StreamableFile(bytes);
  }
}
