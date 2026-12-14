import { Inject, Injectable, Logger } from '@nestjs/common';
import { Apps, TUNAKO_CONFIG, type TunakoConfig } from '@tunako/nest';
import nodemailer from 'nodemailer';
import { call, UpstreamError } from './http';

export interface OutMail {
  from: string;
  replyTo?: string;
  to: Array<{ name?: string | null; address: string; userId?: string | null }>;
  subject: string;
  text: string;
  attachments?: Array<{ fileUrn: string; mode?: 'link' | 'copy' }>;
  sourceUrn: string;
  idempotencyKey: string;
}

/**
 * Mail's `POST /api/transactional` (the service account with `mail:sender`), the sender's own address in
 * `from`. Without Mail, plain SMTP when `SMTP_HOST` is set; otherwise nothing leaves and the caller reports
 * it, so the sender copies the links by hand.
 */
@Injectable()
export class MailClient {
  private readonly log = new Logger('MailClient');
  constructor(
    private readonly apps: Apps,
    @Inject(TUNAKO_CONFIG) private readonly cfg: TunakoConfig,
  ) {}

  get mailEnabled(): boolean {
    return this.apps.isEnabled('mail') && !!process.env.SIGN_SERVICE_TOKEN;
  }

  get smtpEnabled(): boolean {
    return !!process.env.SMTP_HOST;
  }

  /** True when the mail was handed over (queued by Mail, or sent by SMTP). Never throws. */
  async send(m: OutMail): Promise<boolean> {
    try {
      if (this.mailEnabled) {
        await call('Mail', this.cfg.appUrls.mail, 'POST', '/api/transactional', {
          headers: { Authorization: `Bearer ${process.env.SIGN_SERVICE_TOKEN}` },
          json: {
            from: m.from,
            ...(m.replyTo ? { replyTo: m.replyTo } : {}),
            to: m.to,
            subject: m.subject,
            text: m.text,
            ...(m.attachments?.length ? { attachments: m.attachments } : {}),
            source: { app: 'sign', urn: m.sourceUrn },
            idempotencyKey: m.idempotencyKey,
          },
        });
        return true;
      }
      if (this.smtpEnabled) {
        await this.smtp(m);
        return true;
      }
    } catch (err) {
      // A 409 means this idempotency key was already queued: it did go out.
      if (err instanceof UpstreamError && err.status === 409) return true;
      this.log.warn(`mail not sent: ${(err as Error).message}`);
    }
    return false;
  }

  private async smtp(m: OutMail): Promise<void> {
    const transport = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT ?? 587),
      secure: process.env.SMTP_SECURE === 'true',
      ...(process.env.SMTP_USER
        ? { auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } }
        : {}),
      ignoreTLS: process.env.SMTP_INSECURE === 'true',
    });
    await transport.sendMail({
      from: process.env.SMTP_FROM ?? m.from,
      replyTo: m.replyTo ?? m.from,
      to: m.to.map((t) => (t.name ? `"${t.name.replace(/"/g, '')}" <${t.address}>` : t.address)),
      subject: m.subject,
      text: m.text,
    });
  }

  /** The sender's deadline event in their own calendar, with their token (at send time). Null when it fails. */
  async deadlineEvent(
    bearer: string,
    title: string,
    day: string,
    description: string,
  ): Promise<string | null> {
    if (!this.apps.isEnabled('mail')) return null;
    try {
      const base = this.cfg.appUrls.mail;
      const headers = { Authorization: bearer };
      const cals = (await (await call('Mail', base, 'GET', '/api/calendars', { headers })).json()) as Array<{
        id: string;
        kind: string;
      }>;
      const cal = cals.find((c) => c.kind === 'personal');
      if (!cal) return null;
      const next = new Date(`${day}T00:00:00Z`);
      next.setUTCDate(next.getUTCDate() + 1);
      const res = await call('Mail', base, 'POST', '/api/events', {
        headers,
        json: {
          calendarId: cal.id,
          title,
          description,
          start: day,
          end: next.toISOString().slice(0, 10),
          allDay: true,
          sendInvites: false,
        },
      });
      return ((await res.json()) as { urn?: string }).urn ?? null;
    } catch (err) {
      this.log.warn(`deadline event not created: ${(err as Error).message}`);
      return null;
    }
  }
}
