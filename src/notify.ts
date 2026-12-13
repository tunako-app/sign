import { Injectable } from '@nestjs/common';
import { MailClient } from './clients/mail';
import { type Lang, words } from './i18n';
import { Journal } from './journal';
import type { RequestRow, SignerRow } from './requests.service';
import { Settings } from './settings';
import { Urns } from './urns';
import { unseal } from './util';

/**
 * Every mail Sign sends, from the sender's own address (so a recipient sees who asked). The invitation and the
 * reminder carry the words of the sender; the code, the cancellation and the result use the page's language.
 * A mail that could not leave is written in the journal, and the sender still has the link to copy.
 */
@Injectable()
export class Notifier {
  constructor(
    private readonly mail: MailClient,
    private readonly journal: Journal,
    private readonly settings: Settings,
    private readonly urns: Urns,
  ) {}

  linkOf(s: SignerRow, r: RequestRow): string {
    return s.internal || !s.token_enc
      ? this.urns.requestUrl(r.id)
      : this.urns.signingUrl(unseal(s.token_enc));
  }

  async lang(): Promise<Lang> {
    return (await this.settings.get()).languages.default;
  }

  private fill(text: string, r: RequestRow, s: SignerRow): string {
    return text
      .replaceAll('{{signer}}', s.name)
      .replaceAll('{{sender}}', r.sender_name)
      .replaceAll('{{title}}', r.title)
      .replaceAll('{{deadline}}', r.due_at ? r.due_at.toISOString().slice(0, 10) : '-');
  }

  private async deliver(
    r: RequestRow,
    s: SignerRow,
    kind: string,
    subject: string,
    text: string,
    attachments?: Array<{ fileUrn: string; mode?: 'link' | 'copy' }>,
    key: string = String(Date.now()),
  ): Promise<boolean> {
    if (!s.email || !r.sender_email) {
      await this.journal.note(
        r.id,
        `${kind}.not-sent`,
        { kind: 'system' },
        { signer: s.name, why: 'no address' },
      );
      return false;
    }
    const ok = await this.mail.send({
      from: r.sender_email,
      to: [{ name: s.name, address: s.email, userId: s.user_id }],
      subject,
      text,
      attachments,
      sourceUrn: this.urns.request(r.id),
      idempotencyKey: `sign-${kind}-${r.id}-${s.id}-${key}`,
    });
    if (!ok)
      await this.journal.note(
        r.id,
        `${kind}.not-sent`,
        { kind: 'system' },
        { signer: s.name, why: 'mail unavailable' },
      );
    return ok;
  }

  invite(r: RequestRow, s: SignerRow): Promise<boolean> {
    const subject = this.fill(r.subject || '{{title}}', r, s);
    const body = this.fill(r.body || '', r, s);
    return this.deliver(r, s, 'invitation', subject, `${body}\n\n${this.linkOf(s, r)}\n`, undefined, 'once');
  }

  async reminder(r: RequestRow, s: SignerRow, message?: string): Promise<boolean> {
    const w = words(await this.lang());
    const link = this.linkOf(s, r);
    return this.deliver(
      r,
      s,
      'reminder',
      w.reminderSubject(r.title),
      `${message ? `${message}\n\n` : ''}${w.reminderBody(r.title, link)}\n`,
    );
  }

  async cancelled(r: RequestRow, s: SignerRow): Promise<boolean> {
    const w = words(await this.lang());
    return this.deliver(
      r,
      s,
      'cancelled',
      w.cancelledSubject(r.title),
      `${w.cancelledBody(r.title)}\n${r.close_reason ? `\n${r.close_reason}\n` : ''}`,
      undefined,
      'once',
    );
  }

  async refused(r: RequestRow, to: SignerRow, who: string, reason: string): Promise<boolean> {
    const w = words(await this.lang());
    return this.deliver(
      r,
      to,
      'refused',
      w.refusedSubject(r.title),
      `${w.refusedBody(r.title, who, reason)}\n`,
      undefined,
      'once',
    );
  }

  /** The signed PDF and the proof, to a signer or a copy recipient: a link for a colleague, a copy for an outsider. */
  async result(r: RequestRow, s: SignerRow, signedUrn: string, proofUrn: string): Promise<boolean> {
    const w = words(await this.lang());
    const mode = s.internal ? 'link' : 'copy';
    return this.deliver(
      r,
      s,
      'result',
      w.resultSubject(r.title),
      `${w.resultBody(r.title)}\n`,
      [
        { fileUrn: signedUrn, mode },
        { fileUrn: proofUrn, mode },
      ],
      'once',
    );
  }

  /** The one-time code, in the page's language, from the sender's address. */
  async code(r: RequestRow, s: SignerRow, code: string, lang: Lang): Promise<boolean> {
    const w = words(lang);
    return this.deliver(r, s, 'code', w.otpSubject, `${w.otpBody(code, 10)}\n`);
  }
}
