import { Injectable, Logger } from '@nestjs/common';
import { parseUrn } from '@tunako/contracts';
import { Apps, Fga } from '@tunako/nest';
import type { Caller } from './caller';
import { DocsClient } from './clients/docs';
import { Drive, type DriveAuth, type DriveFile } from './clients/drive';
import { UpstreamError } from './clients/http';
import { Sealer } from './clients/sealer';
import { Urns } from './urns';
import { bad, coded, forbidden, MB, missing } from './util';

/** The frozen document of a request, as kept in `requests.doc`. */
export interface Doc {
  fileUrn: string;
  fileId: string;
  version: number;
  name: string;
  pages: number;
  sizeBytes: number;
  sha256: string | null;
  sourceFileUrn: string | null;
  sourceVersion: number | null;
  converted: boolean;
  copied: boolean;
  lockId: string | null;
  folderUrn: string;
  folderId: string;
}

const OFFICE = /\.(docx|xlsx|pptx|odt)$/i;
const MAX = 200 * MB;

/**
 * Freezing: the Drive version a request is about (SIG-001, R-106). Office files become a PDF through Docs, a file the
 * sender may only read is copied into their own space, and a `signature-pending` lock stops any new version of
 * the frozen PDF. A new version of the source is a new request: the frozen PDF is never changed.
 */
@Injectable()
export class Documents {
  private readonly log = new Logger('Documents');

  constructor(
    private readonly drive: Drive,
    private readonly docs: DocsClient,
    private readonly sealer: Sealer,
    private readonly apps: Apps,
    private readonly fga: Fga,
    private readonly urns: Urns,
  ) {}

  /**
   * `sourceFileUrn` is for a caller that made the PDF itself (Docs freezes a copy of the document it sends): the
   * request then still says which file it is about, so Docs can lock that document and the others can follow it.
   * Ignored when Sign converts an Office file (the file picked is then the source anyway).
   */
  async freeze(
    caller: Caller,
    requestId: string,
    fileUrn: string,
    version?: number,
    sourceFileUrn?: string,
  ): Promise<Doc> {
    const p = parseUrn(fileUrn);
    if (p?.app !== 'drive' || p.type !== 'file') bad('fileUrn is not a Drive file');
    const mine: DriveAuth = { bearer: caller.bearer };
    const file = await this.file(mine, p.id);
    if (file.size > MAX) coded(422, 'too-large', 'the file is too large for Sign (200 MB)');
    const wanted = version ?? file.version ?? 1;
    const isPdf = file.mimeType === 'application/pdf' || /\.pdf$/i.test(file.name);

    let pdf: { id: string; name: string; version: number; folderId: string };
    let source: { urn: string; version: number } | null = null;
    let converted = false;
    if (isPdf) {
      pdf = { id: file.id, name: file.name, version: wanted, folderId: file.folderId ?? '' };
      if (sourceFileUrn) {
        const s = parseUrn(sourceFileUrn);
        if (s?.app !== 'drive' || s.type !== 'file') bad('sourceFileUrn is not a Drive file');
        // The caller may view it (Drive answers 403 or 404 otherwise): a request cannot name a file nobody lets them see.
        const origin = await this.file(mine, s.id);
        source = { urn: sourceFileUrn, version: origin.version ?? 1 };
      }
    } else {
      if (!OFFICE.test(file.name) || !this.apps.isEnabled('docs'))
        coded(415, 'not-a-pdf', 'only a PDF can be signed (without Docs no conversion is possible)');
      const out = await this.convert(caller, file, wanted);
      pdf = { id: out.id, name: out.name, version: 1, folderId: out.folderId };
      source = { urn: file.urn, version: wanted };
      converted = true;
    }

    // Lock it for the sender. A sender who may only read is refused (403): the file is copied into their own space.
    let copied = false;
    const actAs: DriveAuth = this.drive.serviceToken ? { actAs: caller.user.id } : mine;
    const holderUrn = this.urns.request(requestId);
    const lock = { version: pdf.version, holderUrn, reason: 'signature-pending', readOnly: true };
    let locked: Awaited<ReturnType<Drive['lock']>>;
    try {
      locked = await this.lock(actAs, pdf.id, lock);
    } catch (err) {
      if (!(err instanceof UpstreamError) || err.status !== 403 || converted) throw map(err);
      const space = await this.drive.personalSpace(mine);
      const copy = await this.drive.copy(mine, pdf.id, space.id, pdf.name);
      pdf = { id: copy.id, name: copy.name, version: copy.version ?? 1, folderId: space.id };
      copied = true;
      locked = await this.lock(actAs, pdf.id, { ...lock, version: pdf.version });
    }
    try {
      const bytes = await this.drive.download(actAs, pdf.id, pdf.version);
      const info = await this.sealer.inspect(bytes);
      return {
        fileUrn: this.urns.driveFile(pdf.id),
        fileId: pdf.id,
        version: pdf.version,
        name: pdf.name,
        pages: info.pages,
        sizeBytes: bytes.length,
        sha256: locked.sha256 ?? null,
        sourceFileUrn: source?.urn ?? null,
        sourceVersion: source?.version ?? null,
        converted,
        copied,
        lockId: locked.id,
        folderUrn: this.urns.driveFolder(pdf.folderId),
        folderId: pdf.folderId,
      };
    } catch (err) {
      await this.drive.unlock(actAs, pdf.id, locked.id).catch(() => undefined);
      if (err instanceof UpstreamError && err.app === 'Sealer' && err.status === 422)
        coded(415, 'not-a-pdf', 'the file is not a readable PDF');
      throw err;
    }
  }

  /**
   * The colleagues of a request read the frozen PDF with their own token (the signing page downloads it from Drive,
   * so Drive's rules decide): the sender, who owns it, shares it with them as readers. A refusal (the sender only
   * edits the file) is logged and does not stop the sending: that colleague then cannot open the PDF.
   */
  async shareWith(caller: Caller, fileId: string, userIds: string[]): Promise<void> {
    for (const userId of new Set(userIds)) {
      if (userId === caller.user.id) continue;
      try {
        await this.drive.share({ bearer: caller.bearer }, fileId, userId);
      } catch (err) {
        this.log.warn(`${userId} cannot read the frozen file ${fileId}: ${(err as Error).message}`);
      }
    }
  }

  private async file(auth: DriveAuth, id: string): Promise<DriveFile> {
    try {
      return await this.drive.file(auth, id);
    } catch (err) {
      throw map(err);
    }
  }

  private async lock(auth: DriveAuth, id: string, l: Parameters<Drive['lock']>[2]) {
    try {
      return await this.drive.lock(auth, id, l);
    } catch (err) {
      if (err instanceof UpstreamError && err.status === 423)
        coded(423, 'frozen', 'the file is frozen by a signed request already');
      throw err;
    }
  }

  private async convert(caller: Caller, file: DriveFile, version: number) {
    const base = file.name.replace(/\.[^.]+$/, '');
    try {
      const out = await this.docs.exportPdf(caller.bearer, file.id, {
        version,
        name: `${base}, pour signature.pdf`,
      });
      const id = out.fileUrn.split(':').slice(-1)[0];
      return { id, name: out.name, folderId: out.folderUrn.split(':').slice(-1)[0] };
    } catch (err) {
      if (err instanceof UpstreamError && err.status === 400)
        coded(415, 'not-convertible', 'this type cannot be converted to PDF');
      throw err;
    }
  }

  /** Releases a lock, best effort: a Drive that does not answer must not keep a request from being cancelled. */
  async release(doc: Doc, senderId: string): Promise<void> {
    if (!doc.lockId) return;
    const auth: DriveAuth = this.drive.serviceToken ? { actAs: senderId } : { bearer: '' };
    try {
      await this.drive.unlock(auth, doc.fileId, doc.lockId);
    } catch {
      // The lock stays until an admin or the retry releases it; the request itself is already closed.
    }
  }

  /** The bytes of the frozen PDF, read as the sender. */
  bytes(doc: Doc, senderId: string): Promise<Buffer> {
    return this.drive.download(
      this.drive.serviceToken ? { actAs: senderId } : { bearer: '' },
      doc.fileId,
      doc.version,
    );
  }

  /** The caller may view the object an `originUrn` names. */
  async mayViewOrigin(userId: string, urn: string): Promise<boolean> {
    return this.fga.canView(userId, urn);
  }
}

function map(err: unknown): unknown {
  if (err instanceof UpstreamError && err.app === 'Drive') {
    if (err.status === 403) return forbidden('you may not view this file');
    if (err.status === 404) return missing('unknown file or version');
  }
  return err;
}
