import { randomInt } from 'node:crypto';
import { HttpException, Inject, Injectable } from '@nestjs/common';
import { Db, TUNAKO_CONFIG, type TunakoConfig } from '@tunako/nest';
import { Drive } from './clients/drive';
import { SmsClient } from './clients/sms';
import { Clock } from './clock';
import { Documents } from './documents';
import { isLang, type Lang, pickLang, SIGNATURE_FONTS, words } from './i18n';
import { Journal } from './journal';
import { Notifier } from './notify';
import { LIVE, type RequestRow, Requests, type SignerRow } from './requests.service';
import { Settings } from './settings';
import { reasonOf, Signing } from './signing.service';
import {
  addMs,
  asBody,
  bad,
  coded,
  conflict,
  DAY,
  maskEmail,
  maskPhone,
  missing,
  RateLimiter,
  randomToken,
  sha256,
} from './util';

const SESSION_MS = 3_600_000;
const CODE_MS = 600_000;
const LOCK_MS = 900_000;
const DOWNLOAD_DAYS = 30;

interface Link {
  r: RequestRow;
  s: SignerRow;
}

/**
 * The people with no account (SIG-014, SIG-015): a unique link, a one-time code, a one-hour session, then the document,
 * the fields and the signature. Every answer for an unknown link is the same 404; the calls are rate limited by
 * link and by address.
 */
@Injectable()
export class PublicSigning {
  private readonly byIp = new RateLimiter(240, 60_000);
  private readonly byLink = new RateLimiter(120, 60_000);

  constructor(
    private readonly db: Db,
    private readonly requests: Requests,
    private readonly signing: Signing,
    private readonly settings: Settings,
    private readonly notifier: Notifier,
    private readonly journal: Journal,
    private readonly drive: Drive,
    private readonly docs: Documents,
    private readonly sms: SmsClient,
    private readonly clock: Clock,
    @Inject(TUNAKO_CONFIG) private readonly cfg: TunakoConfig,
  ) {}

  private limited(): never {
    throw new HttpException({ statusCode: 429, message: 'too many requests' }, 429, {
      cause: { retryAfter: 60 },
    });
  }

  /** The signer a token names, with its request; the same 404 for anything unknown or replaced. */
  private async link(token: string, ip: string): Promise<Link> {
    if (!this.byIp.hit(ip)) this.limited();
    if (!/^[A-Za-z0-9_-]{32,}$/.test(token)) return missing('unknown link');
    if (!this.byLink.hit(sha256(token))) this.limited();
    const { rows } = await this.db.query<SignerRow>('SELECT * FROM signers WHERE token_hash = $1', [
      sha256(token),
    ]);
    const s = rows[0];
    const r = s && (await this.requests.row(s.request_id));
    if (!s || !r) return missing('unknown link');
    return { r, s };
  }

  private async session(
    token: string,
    session: string | undefined,
    ip: string,
  ): Promise<Link & { channel: string }> {
    const l = await this.link(token, ip);
    const { rows } = session
      ? await this.db.query<{ channel: string }>(
          'SELECT channel FROM sessions WHERE token_hash = $1 AND signer_id = $2 AND expires_at > $3',
          [sha256(session), l.s.id, this.clock.now()],
        )
      : { rows: [] };
    if (!rows[0]) throw new HttpException({ statusCode: 401, message: 'ask for a code' }, 401);
    return { ...l, channel: rows[0].channel };
  }

  private state(r: RequestRow) {
    return r.status === 'signed'
      ? 'completed'
      : LIVE.includes(r.status)
        ? 'valid'
        : (r.status as 'cancelled' | 'expired' | 'refused');
  }

  private async lang(requested: string | undefined, accept: string | undefined): Promise<Lang> {
    const s = (await this.settings.get()).languages;
    return requested && isLang(requested) && s.offered.includes(requested)
      ? requested
      : pickLang(accept, s.offered, s.default);
  }

  private channels(s: SignerRow, ready: boolean): Array<'email' | 'sms'> {
    return ready && s.phone ? ['email', 'sms'] : ['email'];
  }

  /** A person can still sign, or fetch their copy of a finished request. */
  private usable(r: RequestRow, s: SignerRow): boolean {
    return (
      (LIVE.includes(r.status) && ['waiting', 'notified', 'opened'].includes(s.state)) ||
      (r.status === 'signed' && s.state === 'signed')
    );
  }

  async open(token: string, ip: string, requestedLang: string | undefined, accept: string | undefined) {
    const { r, s } = await this.link(token, ip);
    if (LIVE.includes(r.status) && ['notified', 'opened', 'waiting'].includes(s.state) && !s.opened_at) {
      await this.db.tx(async (c) => {
        await c.query(
          "UPDATE signers SET opened_at = $2, state = CASE WHEN state = 'notified' THEN 'opened' ELSE state END WHERE id = $1",
          [s.id, this.clock.now()],
        );
        await c.query("UPDATE requests SET status = 'in_progress' WHERE id = $1 AND status = 'sent'", [r.id]);
        await this.journal.add(
          c,
          r.id,
          'signer.opened',
          { kind: 'external', name: s.name },
          { signer: s.name },
          ip,
        );
      });
    }
    const set = await this.settings.get();
    const channels = this.channels(s, this.settings.smsReady(set));
    return {
      state: this.state(r),
      title: r.title,
      senderName: r.sender_name,
      organization: this.cfg.org,
      dueAt: r.due_at?.toISOString() ?? null,
      pages: r.doc.pages,
      level: r.level,
      target: { email: s.email ? maskEmail(s.email) : '', phone: s.phone ? maskPhone(s.phone) : null },
      channels,
      defaultChannel: channels.includes(s.otp_channel) ? s.otp_channel : 'email',
      language: await this.lang(requestedLang, accept),
      languages: set.languages.offered,
    };
  }

  async sendCode(token: string, ip: string, input: unknown, accept: string | undefined) {
    const b = input === undefined ? {} : asBody(input);
    const { r, s } = await this.link(token, ip);
    if (!this.usable(r, s)) return conflict('this link no longer works');
    const set = await this.settings.get();
    const channel =
      b.channel === 'sms' || b.channel === 'email'
        ? b.channel
        : set.smsGateway && s.otp_channel === 'sms'
          ? 'sms'
          : 'email';
    if (channel === 'sms' && (!s.phone || !this.settings.smsReady(set)))
      coded(422, 'no-sms', 'sms is not available for this link');
    const now = this.clock.now();
    const recent = (s.codes_sent_at ?? []).filter((t) => now.getTime() - t.getTime() < 3_600_000);
    if (recent.length >= 5)
      throw new HttpException({ statusCode: 429, code: 'too-many-codes', message: 'try again later' }, 429, {
        cause: { retryAfter: 3600 },
      });
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const lang = await this.lang(undefined, accept);
    const expiresAt = addMs(now, CODE_MS);
    await this.db.tx(async (c) => {
      await c.query(
        `INSERT INTO otp_codes (signer_id, code_hash, channel, expires_at) VALUES ($1,$2,$3,$4)
         ON CONFLICT (signer_id) DO UPDATE SET code_hash = $2, channel = $3, expires_at = $4`,
        [s.id, sha256(`${s.id}:${code}`), channel, expiresAt],
      );
      await c.query('UPDATE signers SET codes_sent_at = $2 WHERE id = $1', [s.id, [...recent, now]]);
    });
    let sent = false;
    if (channel === 'sms') {
      const secret = this.settings.gatewaySecret(set);
      if (secret && set.smsGateway) {
        sent = await this.sms
          .send(
            { baseUrl: set.smsGateway.baseUrl, from: set.smsGateway.from, secret },
            s.phone as string,
            words(lang).otpBody(code, 10),
          )
          .then(
            () => true,
            () => false,
          );
      }
    } else sent = await this.notifier.code(r, s, code, lang);
    await this.journal.note(
      r.id,
      'code.sent',
      { kind: 'external', name: s.name },
      { signer: s.name, channel, delivered: sent },
      ip,
    );
    if (!sent) coded(503, 'code-not-sent', 'the code could not be sent: ask the sender for another way');
    return {
      channel,
      target: channel === 'sms' ? maskPhone(s.phone as string) : maskEmail(s.email as string),
      expiresAt: expiresAt.toISOString(),
    };
  }

  async verify(token: string, ip: string, input: unknown) {
    const b = asBody(input);
    if (typeof b.code !== 'string' || !/^[0-9]{6}$/.test(b.code)) return bad('code must be six digits');
    const { r, s } = await this.link(token, ip);
    if (!this.usable(r, s)) return conflict('this link no longer works');
    const now = this.clock.now();
    if (s.locked_until && s.locked_until > now)
      throw new HttpException(
        { statusCode: 423, code: 'locked', message: 'too many wrong codes: try again in 15 minutes' },
        423,
      );
    const { rows } = await this.db.query<{ code_hash: string; channel: string; expires_at: Date }>(
      'SELECT * FROM otp_codes WHERE signer_id = $1',
      [s.id],
    );
    const otp = rows[0];
    if (!otp || otp.expires_at <= now || otp.code_hash !== sha256(`${s.id}:${b.code}`)) {
      const failed = (
        await this.db.query<{ failed_codes: number }>(
          'UPDATE signers SET failed_codes = failed_codes + 1 WHERE id = $1 RETURNING failed_codes',
          [s.id],
        )
      ).rows[0].failed_codes;
      await this.journal.note(
        r.id,
        'code.failed',
        { kind: 'external', name: s.name },
        { signer: s.name },
        ip,
      );
      if (failed >= 5) {
        await this.db.query('UPDATE signers SET failed_codes = 0, locked_until = $2 WHERE id = $1', [
          s.id,
          addMs(now, LOCK_MS),
        ]);
        throw new HttpException(
          { statusCode: 423, code: 'locked', message: 'too many wrong codes: try again in 15 minutes' },
          423,
        );
      }
      throw new HttpException(
        { statusCode: 400, message: 'wrong or expired code', triesLeft: 5 - failed },
        400,
      );
    }
    const session = randomToken();
    const expiresAt = addMs(now, SESSION_MS);
    await this.db.tx(async (c) => {
      await c.query('DELETE FROM otp_codes WHERE signer_id = $1', [s.id]);
      await c.query('UPDATE signers SET failed_codes = 0 WHERE id = $1', [s.id]);
      await c.query(
        'INSERT INTO sessions (token_hash, signer_id, channel, expires_at) VALUES ($1,$2,$3,$4)',
        [sha256(session), s.id, otp.channel, expiresAt],
      );
      await this.journal.add(
        c,
        r.id,
        'signer.verified',
        { kind: 'external', name: s.name },
        { signer: s.name, channel: otp.channel },
        ip,
      );
    });
    return { session, expiresAt: expiresAt.toISOString() };
  }

  private next(signers: SignerRow[], me: SignerRow, lang: Lang): string | null {
    const after = signers.filter((x) => x.role === 'signer' && x.state !== 'replaced' && x.step > me.step);
    if (!after.length) return null;
    return words(lang).next(after.map((x) => x.name).join(', '));
  }

  async context(
    token: string,
    session: string | undefined,
    ip: string,
    requestedLang: string | undefined,
    accept: string | undefined,
  ) {
    const { r, s } = await this.session(token, session, ip);
    if (!LIVE.includes(r.status)) return conflict('this link no longer works');
    const lang = await this.lang(requestedLang, accept);
    const signers = await this.requests.signers(r.id);
    if (s.state === 'waiting')
      throw new HttpException(
        {
          statusCode: 409,
          code: 'not-your-turn',
          message: 'it is not your turn yet',
          waitingFor: this.signing.waitingFor(signers, s),
        },
        409,
      );
    const set = await this.settings.get();
    const fields = (await this.requests.fields(r.id)).filter((f) => f.signer_id === s.id);
    await this.journal.note(
      r.id,
      'signer.context',
      { kind: 'external', name: s.name },
      { signer: s.name },
      ip,
    );
    return {
      title: r.title,
      senderName: r.sender_name,
      document: this.requests.documentView(r.doc),
      signerName: s.name,
      role: s.role,
      myFields: fields.map((f) => this.requests.fieldView(f)),
      values: fields.filter((f) => f.value).map((f) => ({ fieldId: f.id, ...(f.value as object) })),
      myTurn: true,
      waitingFor: [],
      next: this.next(signers, s, lang),
      dueAt: r.due_at?.toISOString() ?? null,
      consentText: words(lang).consent,
      dataNotice: words(lang).notice(set.proofRetentionYears),
      retentionYears: set.proofRetentionYears,
      marks: ['draw', 'type', 'upload'],
      fonts: SIGNATURE_FONTS,
      language: lang,
    };
  }

  async document(token: string, session: string | undefined, ip: string): Promise<Buffer> {
    const { r, s } = await this.session(token, session, ip);
    if (!LIVE.includes(r.status) || s.state === 'waiting') return conflict('this link no longer works');
    const seen = await this.db.query(
      "SELECT 1 FROM journal WHERE request_id = $1 AND type = 'document.opened' AND detail ->> 'signer' = $2 LIMIT 1",
      [r.id, s.name],
    );
    if (!seen.rowCount)
      await this.journal.note(
        r.id,
        'document.opened',
        { kind: 'external', name: s.name },
        { signer: s.name },
        ip,
      );
    return this.docs.bytes(r.doc, r.sender_id);
  }

  private result(r: RequestRow, s: SignerRow, signers: SignerRow[], lang: Lang) {
    const completed = r.status === 'signed';
    return {
      state: completed ? 'completed' : 'signed',
      ...(completed
        ? { downloadUntil: addMs(r.completed_at as Date, DOWNLOAD_DAYS * DAY).toISOString() }
        : {}),
      next: completed ? null : this.next(signers, s, lang),
    };
  }

  async sign(
    token: string,
    session: string | undefined,
    ip: string,
    input: unknown,
    accept: string | undefined,
  ) {
    const { r, s, channel } = await this.session(token, session, ip);
    const lang = await this.lang(undefined, accept);
    if (s.state !== 'signed') {
      const p = this.signing.payload(asBody(input));
      await this.signing.record(r, s, p, `link-and-code-${channel === 'sms' ? 'sms' : 'mail'}`, ip, {
        kind: 'external',
        name: s.name,
      });
    }
    const fresh = (await this.requests.row(r.id)) as RequestRow;
    return this.result(fresh, s, await this.requests.signers(r.id), lang);
  }

  async refuse(token: string, session: string | undefined, ip: string, input: unknown) {
    const reason = reasonOf(asBody(input));
    const { r, s } = await this.session(token, session, ip);
    if (s.state === 'refused') return { state: 'refused' };
    await this.signing.refuse(r, s, reason, { kind: 'external', name: s.name }, ip);
    return { state: 'refused' };
  }

  /** The sealed PDF for a person who signed, for 30 days after the completion. */
  async signed(token: string, session: string | undefined, ip: string): Promise<Buffer> {
    const { r, s } = await this.session(token, session, ip);
    if (r.status !== 'signed' || s.state !== 'signed') return conflict('the request is not completed yet');
    if (this.clock.now().getTime() > (r.completed_at as Date).getTime() + DOWNLOAD_DAYS * DAY)
      return missing('the 30 days passed');
    const id = (r.evidence as { signedFileUrn: string }).signedFileUrn.split(':').slice(-1)[0];
    return this.drive.download(this.drive.serviceToken ? { actAs: r.sender_id } : { bearer: '' }, id);
  }
}
