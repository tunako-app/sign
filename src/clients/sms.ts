import { Injectable } from '@nestjs/common';
import { call } from './http';

/** The admin's SMS gateway, the generic connector of the contract: `POST <baseUrl>` with a bearer secret. */
@Injectable()
export class SmsClient {
  async send(g: { baseUrl: string; from?: string; secret: string }, to: string, text: string): Promise<void> {
    await call('SMS gateway', g.baseUrl, 'POST', '', {
      headers: { Authorization: `Bearer ${g.secret}` },
      json: { to, from: g.from ?? '', text },
      timeoutMs: 15_000,
    });
  }
}
