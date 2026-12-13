import { Inject, Injectable } from '@nestjs/common';
import { TUNAKO_CONFIG, type TunakoConfig } from '@tunako/nest';
import { call, UpstreamError } from './http';

export interface DriveFile {
  id: string;
  urn: string;
  name: string;
  ownerId?: string;
  mimeType: string;
  size: number;
  folderId?: string;
  version?: number;
}
export interface DriveLock {
  id: string;
  fileId: string;
  version: number;
  sha256?: string | null;
}

/** Who Drive is called for: with the caller's own token, or as Sign's service account acting for a user. */
export type DriveAuth = { bearer: string } | { actAs: string };

/**
 * Drive's REST API (`openapi/drive.yaml`). The freeze and the writes of a result go through Sign's service
 * account with `X-Tunako-Act-As` (the sealed PDF of an external signing has nobody signed in); reading what the
 * caller picks uses the caller's own token, so Drive's rules decide. Sign never reads Drive's database.
 */
@Injectable()
export class Drive {
  constructor(@Inject(TUNAKO_CONFIG) private readonly cfg: TunakoConfig) {}

  get serviceToken(): string | null {
    return process.env.SIGN_SERVICE_TOKEN || null;
  }

  private headers(auth: DriveAuth): Record<string, string> {
    if ('bearer' in auth) return { Authorization: auth.bearer };
    if (!this.serviceToken)
      throw new UpstreamError('Drive', 503, 'SIGN_SERVICE_TOKEN is not set: Sign cannot act for a user');
    return { Authorization: `Bearer ${this.serviceToken}`, 'X-Tunako-Act-As': auth.actAs };
  }

  private req(auth: DriveAuth, method: string, path: string, o: { json?: unknown; form?: FormData } = {}) {
    return call('Drive', this.cfg.appUrls.drive, method, path, { headers: this.headers(auth), ...o });
  }

  private async json<T>(auth: DriveAuth, method: string, path: string, json?: unknown): Promise<T> {
    return (await this.req(auth, method, path, { json })).json() as Promise<T>;
  }

  file = (auth: DriveAuth, id: string) => this.json<DriveFile>(auth, 'GET', `/api/files/${enc(id)}`);

  /** Shares a file with a user (the owner's call, idempotent): `reader` reads and downloads, nothing more. */
  async share(auth: DriveAuth, id: string, userId: string, role: 'reader' = 'reader'): Promise<void> {
    await this.req(auth, 'POST', `/api/files/${enc(id)}/shares`, { json: { userId, role } });
  }

  async download(auth: DriveAuth, id: string, version?: number): Promise<Buffer> {
    const path = version
      ? `/api/files/${enc(id)}/versions/${version}/download`
      : `/api/files/${enc(id)}/download`;
    return Buffer.from(await (await this.req(auth, 'GET', path)).arrayBuffer());
  }

  async personalSpace(auth: DriveAuth): Promise<{ id: string; urn: string }> {
    const spaces = await this.json<Array<{ id: string; urn: string; spaceKind?: string }>>(
      auth,
      'GET',
      '/api/spaces',
    );
    const mine = spaces.find((s) => s.spaceKind === 'personal');
    if (!mine) throw new UpstreamError('Drive', 404, 'no personal space in Drive');
    return mine;
  }

  copy = (auth: DriveAuth, id: string, folderId: string, name?: string) =>
    this.json<DriveFile>(auth, 'POST', `/api/files/${enc(id)}/copy`, { folderId, ...(name ? { name } : {}) });

  lock = (
    auth: DriveAuth,
    id: string,
    lock: { version: number; holderUrn: string; reason: string; readOnly: boolean },
  ) => this.json<DriveLock>(auth, 'POST', `/api/files/${enc(id)}/locks`, lock);

  async unlock(auth: DriveAuth, id: string, lockId: string): Promise<void> {
    await this.req(auth, 'DELETE', `/api/files/${enc(id)}/locks/${enc(lockId)}`);
  }

  async upload(
    auth: DriveAuth,
    folderId: string,
    name: string,
    mime: string,
    bytes: Buffer,
  ): Promise<DriveFile> {
    const form = new FormData();
    form.set('file', new Blob([new Uint8Array(bytes)], { type: mime }), name);
    form.set('name', name);
    form.set('folderId', folderId);
    return (await this.req(auth, 'POST', '/api/files/upload', { form })).json() as Promise<DriveFile>;
  }
}

const enc = encodeURIComponent;
