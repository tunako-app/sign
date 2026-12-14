import { Injectable } from '@nestjs/common';
import { call, UpstreamError } from './http';

export interface Mark {
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
  image?: string;
  text?: string;
}

export interface SealInput {
  pdf: Buffer;
  marks: Mark[];
  p12: string;
  passphrase: string;
  reason: string;
  location?: string;
  signerName?: string;
  stampText: string;
  timestampUrl?: string | null;
  fieldName?: string;
}

/** The pyHanko sidecar (`sealer/`). It holds no state: certificate, marks and PDF travel in every call. */
@Injectable()
export class Sealer {
  private get base() {
    return process.env.SEALER_URL ?? 'http://127.0.0.1:5150';
  }

  private async post<T>(path: string, json: unknown): Promise<T> {
    const headers: Record<string, string> = process.env.SEALER_TOKEN
      ? { 'X-Sealer-Token': process.env.SEALER_TOKEN }
      : {};
    try {
      return (await (
        await call('Sealer', this.base, 'POST', path, { headers, json, timeoutMs: 120_000 })
      ).json()) as T;
    } catch (err) {
      if (err instanceof UpstreamError && err.status === 422) throw err; // a problem with the input: kept as is
      throw err;
    }
  }

  inspect = (pdf: Buffer) =>
    this.post<{ pages: number; sizes: Array<[number, number]> }>('/inspect', { pdf: pdf.toString('base64') });

  async seal(i: SealInput): Promise<{ pdf: Buffer; subject: string; timestamped: boolean }> {
    const r = await this.post<{ pdf: string; subject: string; timestamped: boolean }>('/seal', {
      ...i,
      pdf: i.pdf.toString('base64'),
    });
    return { ...r, pdf: Buffer.from(r.pdf, 'base64') };
  }

  async certificate(organization: string, passphrase: string) {
    return this.post<{ p12: string; subject: string; validUntil: string }>('/certificate', {
      organization,
      passphrase,
    });
  }

  async proof(doc: unknown): Promise<Buffer> {
    return Buffer.from((await this.post<{ pdf: string }>('/proof', doc)).pdf, 'base64');
  }
}
