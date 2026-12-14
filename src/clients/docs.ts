import { Inject, Injectable } from '@nestjs/common';
import { TUNAKO_CONFIG, type TunakoConfig } from '@tunako/nest';
import { call } from './http';

/** Docs's export (`POST /api/documents/{fileId}/exports`): how an Office file becomes the PDF Sign freezes. */
@Injectable()
export class DocsClient {
  constructor(@Inject(TUNAKO_CONFIG) private readonly cfg: TunakoConfig) {}

  async exportPdf(bearer: string, fileId: string, o: { version?: number; name?: string; folderId?: string }) {
    const res = await call(
      'Docs',
      this.cfg.appUrls.docs,
      'POST',
      `/api/documents/${encodeURIComponent(fileId)}/exports`,
      {
        headers: { Authorization: bearer },
        json: { format: 'pdf', ...o },
        timeoutMs: 120_000,
      },
    );
    return (await res.json()) as { fileUrn: string; name: string; folderUrn: string; pages?: number | null };
  }
}
