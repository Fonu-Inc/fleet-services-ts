/** Ticket attachments come from outside the trust boundary, like any tenant document upload. */
export type TicketFileScanVerdict = {
  /** False when no scanner examined the file. */
  scanned: boolean;
  clean: boolean;
  reason?: string;
};

export interface TicketFileScanner {
  scan(filename: string, contentType: string, buffer: Buffer): Promise<TicketFileScanVerdict>;
}

export const TICKET_FILE_SCANNER = Symbol('TICKET_FILE_SCANNER');

/** Until a real scanner is wired: reports it scanned nothing, so DOCUMENT_SCAN_REQUIRED decides. */
export class UnscannedTicketFileScanner implements TicketFileScanner {
  async scan(): Promise<TicketFileScanVerdict> {
    return { scanned: false, clean: false, reason: 'no scanner configured' };
  }
}

/** Why an upload is refused, or null when it may be kept. A file nobody examined is refused when scanning is required. */
export function scanRefusal(verdict: TicketFileScanVerdict, scanRequired: boolean): string | null {
  if (verdict.scanned && !verdict.clean) return verdict.reason ?? 'flagged by scanner';
  if (!verdict.scanned && scanRequired) return verdict.reason ?? 'scanning is required but unavailable';
  return null;
}
