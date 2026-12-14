import { Inject, Injectable } from '@nestjs/common';
import { Apps, Db, Fga, Outbox, TUNAKO_CONFIG, type TunakoConfig } from '@tunako/nest';
import { Access } from './access';
import type { Caller } from './caller';
import { MailClient } from './clients/mail';
import { Clock } from './clock';
import { Directory } from './directory';
import { type Doc, Documents } from './documents';
import { Journal } from './journal';
import { parseReminders, type Reminders, Settings } from './settings';
import { Urns } from './urns';
import { asBody, type Body, bad, coded, conflict, DAY, forbidden, maskPhone, newId, unseal } from './util';

export interface RequestRow {
  id: string;
  sender_id: string;
  sender_name: string;
  sender_email: string | null;
  title: string;
  status: string;
  level: string;
  subject: string | null;
  body: string | null;
  due_at: Date | null;
  reminders: Reminders;
  amount: { amount: number; currency: string } | null;
  origin_urn: string | null;
  origin_label: string | null;
  doc: Doc;
  evidence: Record<string, unknown> | null;
  due_event_urn: string | null;
  close_reason: string | null;
  created_at: Date;
  sent_at: Date | null;
  closed_at: Date | null;
  completed_at: Date | null;
}

export interface SignerRow {
  id: string;
  request_id: string;
  user_id: string | null;
  name: string;
  email: string | null;
  phone: string | null;
  source_urn: string | null;
  role: 'signer' | 'reviewer' | 'copy';
  step: number;
  position: number;
  internal: boolean;
  otp_channel: 'email' | 'sms';
  state: string;
  token_hash: string | null;
  token_enc: string | null;
  opened_at: Date | null;
  signed_at: Date | null;
  last_reminder_at: Date | null;
  next_reminder_at: Date | null;
  last_manual_reminder_at: Date | null;
  reminders_sent: number;
  replaced_by: string | null;
  mark: { mode: string; image?: string; text?: string; font?: string } | null;
  consent: { accepted: true; acceptedAt?: string; readThrough?: boolean; at: string } | null;
  ip: string | null;
  identity: string | null;
  review: { decision: string; comment?: string; at: string } | null;
  failed_codes: number;
  locked_until: Date | null;
  codes_sent_at: Date[] | null;
}

export interface FieldRow {
  id: string;
  request_id: string;
  signer_id: string;
  kind: string;
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
  required: boolean;
  label: string | null;
  value: Record<string, unknown> | null;
}

export const LIVE = ['sent', 'in_progress'];
export const FINISHED = ['signed', 'refused', 'expired', 'cancelled'];
const KINDS = ['signature', 'initials', 'date', 'name', 'text', 'checkbox', 'attachment'];

/** Who is looking: decides whether addresses, links and IPs show. */
export interface Viewer {
  id: string;
  /** The sender of the request, or an admin. */
  privileged: boolean;
}

@Injectable()
export class Requests {
  constructor(
    readonly db: Db,
    readonly _fga: Fga,
    private readonly outbox: Outbox,
    private readonly access: Access,
    private readonly docs: Documents,
    private readonly journal: Journal,
    private readonly settings: Settings,
    private readonly directory: Directory,
    private readonly urns: Urns,
    private readonly clock: Clock,
    readonly _mail: MailClient,
    readonly _apps: Apps,
    @Inject(TUNAKO_CONFIG) private readonly cfg: TunakoConfig,
  ) {}

  // ---- reading ----

  async row(id: string): Promise<RequestRow | null> {
    if (!/^[0-9a-f-]{36}$/.test(id)) return null;
    const { rows } = await this.db.query<RequestRow>('SELECT * FROM requests WHERE id = $1', [id]);
    return rows[0] ?? null;
  }

  async signers(requestId: string): Promise<SignerRow[]> {
    const { rows } = await this.db.query<SignerRow>(
      'SELECT * FROM signers WHERE request_id = $1 ORDER BY step, position, name',
      [requestId],
    );
    return rows;
  }

  async fields(requestId: string): Promise<FieldRow[]> {
    const { rows } = await this.db.query<FieldRow>(
      'SELECT * FROM fields WHERE request_id = $1 ORDER BY page, y, x',
      [requestId],
    );
    return rows;
  }

  /** The request the caller may view, or 403 (the same answer whether or not it exists). */
  async viewable(userId: string, id: string): Promise<RequestRow> {
    const r = await this.row(id);
    if (!r || !(await this.access.canView(userId, id))) return forbidden();
    return r;
  }

  /** The request, for its sender (403 for anybody else). */
  async owned(userId: string, id: string): Promise<RequestRow> {
    const r = await this.row(id);
    if (!r || r.sender_id !== userId) return forbidden('only the sender may do this');
    return r;
  }

  async viewer(userId: string, r: RequestRow): Promise<Viewer> {
    return { id: userId, privileged: r.sender_id === userId || (await this.access.isAdmin(userId)) };
  }

  /** Rows grouped for a page of summaries. */
  async withSigners(rows: RequestRow[]): Promise<Map<string, SignerRow[]>> {
    const out = new Map<string, SignerRow[]>();
    if (!rows.length) return out;
    const { rows: s } = await this.db.query<SignerRow>(
      'SELECT * FROM signers WHERE request_id = ANY($1) ORDER BY step, position, name',
      [rows.map((r) => r.id)],
    );
    for (const x of s) out.set(x.request_id, [...(out.get(x.request_id) ?? []), x]);
    return out;
  }

  signerView(s: SignerRow, v: Viewer, r: RequestRow) {
    return {
      id: s.id,
      userId: s.user_id,
      name: s.name,
      ...(v.privileged ? { email: s.email } : {}),
      phoneMasked: s.phone ? maskPhone(s.phone) : null,
      sourceUrn: s.source_urn,
      role: s.role,
      step: s.step,
      internal: s.internal,
      otpChannel: s.otp_channel,
      state: s.state,
      openedAt: s.opened_at?.toISOString() ?? null,
      signedAt: s.signed_at?.toISOString() ?? null,
      lastReminderAt: s.last_reminder_at?.toISOString() ?? null,
      nextReminderAt: s.next_reminder_at?.toISOString() ?? null,
      remindersSent: s.reminders_sent,
      link:
        v.privileged && !s.internal && s.token_enc && LIVE.includes(r.status)
          ? this.urns.signingUrl(unseal(s.token_enc))
          : null,
      replacedBy: s.replaced_by,
    };
  }

  progress(signers: SignerRow[]) {
    const mine = signers.filter((s) => s.state !== 'replaced');
    const need = mine.filter((s) => s.role === 'signer');
    const open = mine.filter((s) => s.role !== 'copy' && !['signed', 'reviewed'].includes(s.state));
    return {
      signed: need.filter((s) => s.state === 'signed').length,
      required: need.length,
      currentStep: open.length ? Math.min(...open.map((s) => s.step)) : null,
    };
  }

  order(signers: SignerRow[]): 'sequential' | 'parallel' | 'stepped' {
    const people = signers.filter((s) => s.role !== 'copy' && s.state !== 'replaced');
    const steps = new Set(people.map((s) => s.step));
    if (people.length > 1 && steps.size === 1) return 'parallel';
    return steps.size === people.length ? 'sequential' : 'stepped';
  }

  overdue(r: RequestRow, signers: SignerRow[]): boolean {
    if (!LIVE.includes(r.status)) return false;
    const now = this.clock.now().getTime();
    if (r.due_at && r.due_at.getTime() < now) return true;
    const first = r.reminders.firstAfterDays * DAY;
    return !!r.sent_at && now - r.sent_at.getTime() > first && this.progress(signers).signed === 0;
  }

  summary(r: RequestRow, signers: SignerRow[], v: Viewer) {
    const live = signers.filter((s) => s.state !== 'replaced' || v.privileged);
    const me = signers.find(
      (s) => s.user_id === v.id && s.role !== 'copy' && ['notified', 'opened'].includes(s.state),
    );
    return {
      id: r.id,
      urn: this.urns.request(r.id),
      title: r.title,
      subtitle: r.origin_label,
      status: r.status,
      senderId: r.sender_id,
      order: this.order(signers),
      origin: r.origin_urn
        ? { urn: r.origin_urn, ...(r.origin_label ? { label: r.origin_label } : {}) }
        : null,
      signers: live.map((s) => this.signerView(s, v, r)),
      progress: this.progress(signers),
      overdue: this.overdue(r, signers),
      amount: r.amount,
      createdAt: r.created_at.toISOString(),
      sentAt: r.sent_at?.toISOString() ?? null,
      dueAt: r.due_at?.toISOString() ?? null,
      closedAt: r.closed_at?.toISOString() ?? null,
      myTurn: !!me && LIVE.includes(r.status),
    };
  }

  documentView(doc: Doc) {
    return {
      fileUrn: doc.fileUrn,
      version: doc.version,
      name: doc.name,
      pages: doc.pages,
      sizeBytes: doc.sizeBytes,
      sha256: doc.sha256 ?? undefined,
      sourceFileUrn: doc.sourceFileUrn,
      sourceVersion: doc.sourceVersion,
      converted: doc.converted,
      copied: doc.copied,
      lockId: doc.lockId,
      folderUrn: doc.folderUrn,
    };
  }

  fieldView(f: FieldRow) {
    return {
      id: f.id,
      kind: f.kind,
      page: f.page,
      x: f.x,
      y: f.y,
      width: f.width,
      height: f.height,
      signerId: f.signer_id,
      required: f.required,
      label: f.label,
      filled: f.value !== null,
    };
  }

  /** The whole request as the API answers it. */
  async full(r: RequestRow, v: Viewer) {
    const signers = await this.signers(r.id);
    const fields = await this.fields(r.id);
    return {
      ...this.summary(r, signers, v),
      level: r.level,
      message: { subject: r.subject ?? '', body: r.body ?? '' },
      reminders: r.reminders,
      document: this.documentView(r.doc),
      fields: fields.map((f) => this.fieldView(f)),
      evidence: r.evidence ? await this.evidenceOf(r) : null,
      nextDueEventUrn: r.due_event_urn,
    };
  }

  async evidenceOf(r: RequestRow) {
    const { rows } = await this.db.query<{
      name: string;
      role: string;
      status: string;
      sent_at: Date | null;
    }>('SELECT name, role, status, sent_at FROM copies WHERE request_id = $1 ORDER BY id', [r.id]);
    return {
      ...(r.evidence ?? {}),
      copies: rows.map((c) => ({
        name: c.name,
        role: c.role,
        status: c.status,
        sentAt: c.sent_at?.toISOString() ?? null,
      })),
    };
  }

  // ---- creating ----

  async create(caller: Caller, input: unknown) {
    const b = asBody(input);
    if (!(await this.access.callerHas(caller, 'sender')))
      return forbidden('you are not allowed to send for signature');
    if (typeof b.fileUrn !== 'string') return bad('fileUrn is required');
    if (b.level !== undefined && !this.settings.levelAvailable(String(b.level)))
      coded(422, 'level-unavailable', `the level ${b.level} is not available`);
    const key = typeof b.idempotencyKey === 'string' ? b.idempotencyKey : null;
    if (key) {
      const { rows } = await this.db.query<{ id: string }>(
        'SELECT id FROM requests WHERE sender_id = $1 AND idempotency_key = $2',
        [caller.user.id, key],
      );
      if (rows[0])
        return this.full((await this.row(rows[0].id)) as RequestRow, {
          id: caller.user.id,
          privileged: true,
        });
    }
    if (typeof b.originUrn === 'string' && !(await this.docs.mayViewOrigin(caller.user.id, b.originUrn)))
      return forbidden('you may not view the object this request is about');
    const settings = await this.settings.get();
    const due = b.dueAt === undefined ? null : futureDate(b.dueAt, this.clock.now());
    const template = pickTemplate(b.message, settings.messageTemplates);
    const signerInputs = Array.isArray(b.signers) ? b.signers : [];
    const signers = await this.prepareSigners(signerInputs, settings);

    const id = newId();
    const doc = await this.docs.freeze(
      caller,
      id,
      b.fileUrn,
      typeof b.version === 'number' ? b.version : undefined,
      typeof b.sourceFileUrn === 'string' ? b.sourceFileUrn : undefined,
    );
    const email = caller.email ?? (await this.directory.byId(caller.user.id))?.email ?? null;
    try {
      await this.db.tx(async (c) => {
        await c.query(
          `INSERT INTO requests (id, sender_id, sender_name, sender_email, title, level, subject, body, due_at, reminders,
                                 amount, origin_urn, origin_label, doc, idempotency_key)
           VALUES ($1,$2,$3,$4,$5,'simple',$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
          [
            id,
            caller.user.id,
            caller.user.name,
            email,
            (typeof b.title === 'string' && b.title.trim()) || doc.name.replace(/\.pdf$/i, ''),
            template.subject,
            template.body,
            due,
            JSON.stringify(b.reminders ? parseReminders(b.reminders) : settings.reminders),
            b.amount ? JSON.stringify(parseMoney(b.amount)) : null,
            typeof b.originUrn === 'string' ? b.originUrn : null,
            typeof b.originLabel === 'string' ? b.originLabel : null,
            JSON.stringify(doc),
            key,
          ],
        );
        await this.journal.add(
          c,
          id,
          'request.created',
          { kind: 'user', userId: caller.user.id, name: caller.user.name },
          { title: b.title ?? doc.name },
        );
        await this.journal.add(
          c,
          id,
          'document.frozen',
          { kind: 'drive' },
          {
            fileUrn: doc.fileUrn,
            version: doc.version,
            sha256: doc.sha256,
            converted: doc.converted,
            copied: doc.copied,
          },
        );
        await this.insertSigners(c, id, signers, []);
        if (Array.isArray(b.fields))
          await this.insertFields(c, id, doc, b.fields, await this.signerIds(c, id));
        else if (b.defaultSignaturePlacement === true) await this.placeDefaultFields(c, id);
      });
    } catch (err) {
      await this.docs.release(doc, caller.user.id);
      throw err;
    }
    await this.access.write(this.access.requestTuples(id, this.cfg.org, caller.user.id));
    return this.full((await this.row(id)) as RequestRow, { id: caller.user.id, privileged: true });
  }

  // ---- the signers of a draft ----

  async prepareSigners(
    list: unknown[],
    settings: Awaited<ReturnType<Settings['get']>>,
  ): Promise<PreparedSigner[]> {
    const out: PreparedSigner[] = [];
    for (const item of list) {
      const s = asBody(item);
      const role = s.role;
      if (role !== 'signer' && role !== 'reviewer' && role !== 'copy')
        return bad('role must be signer, reviewer or copy');
      if (typeof s.step !== 'number' || !Number.isInteger(s.step) || s.step < 1 || s.step > 20)
        return bad('step must be 1 to 20');
      let name = typeof s.name === 'string' ? s.name.trim() : '';
      let email = typeof s.email === 'string' ? s.email.trim() : '';
      const userId = typeof s.userId === 'string' ? s.userId : null;
      if (userId) {
        const p = await this.directory.byId(userId);
        if (p) {
          name = p.name;
          email = p.email ?? email;
        }
      }
      if (role === 'reviewer' && !userId) return bad('a reviewer must be a user of the organization');
      if (!name) return bad('a signer needs a name');
      if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return bad(`${name} has no address`);
      const channel = s.otpChannel === 'sms' ? 'sms' : 'email';
      const phone = typeof s.phone === 'string' && s.phone.trim() ? s.phone.trim() : null;
      if (channel === 'sms') {
        if (!phone) return bad('sms needs a phone number');
        if (!this.settings.smsReady(settings)) coded(422, 'no-gateway', 'no SMS gateway is configured');
      }
      out.push({
        userId,
        name,
        email,
        phone,
        sourceUrn: typeof s.sourceUrn === 'string' ? s.sourceUrn : null,
        role,
        step: s.step,
        otpChannel: channel,
      });
    }
    const seen = new Set<string>();
    for (const s of out) {
      const k = `${s.step}:${s.userId ?? s.email.toLowerCase()}`;
      if (seen.has(k)) return bad(`${s.name} appears twice in step ${s.step}`);
      seen.add(k);
    }
    return out;
  }

  /** Writes the signers, keeping the id of a person already in the draft so their fields stay attached. */
  async insertSigners(
    c: Tx,
    requestId: string,
    next: PreparedSigner[],
    existing: SignerRow[],
  ): Promise<void> {
    const keep = new Set<string>();
    let position = 0;
    for (const s of next) {
      const found = existing.find((e) =>
        s.userId ? e.user_id === s.userId : e.email?.toLowerCase() === s.email.toLowerCase(),
      );
      position++;
      if (found && !keep.has(found.id)) {
        keep.add(found.id);
        await c.query(
          `UPDATE signers SET name=$2, email=$3, phone=$4, source_urn=$5, role=$6, step=$7, position=$8, otp_channel=$9, user_id=$10, internal=$11
           WHERE id = $1`,
          [
            found.id,
            s.name,
            s.email,
            s.phone,
            s.sourceUrn,
            s.role,
            s.step,
            position,
            s.otpChannel,
            s.userId,
            !!s.userId,
          ],
        );
      } else {
        await c.query(
          `INSERT INTO signers (request_id, user_id, name, email, phone, source_urn, role, step, position, internal, otp_channel)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [
            requestId,
            s.userId,
            s.name,
            s.email,
            s.phone,
            s.sourceUrn,
            s.role,
            s.step,
            position,
            !!s.userId,
            s.otpChannel,
          ],
        );
      }
    }
    const drop = existing.filter((e) => !keep.has(e.id)).map((e) => e.id);
    if (drop.length) await c.query('DELETE FROM signers WHERE id = ANY($1)', [drop]);
    await c.query(
      "DELETE FROM fields f USING signers s WHERE f.signer_id = s.id AND s.request_id = $1 AND s.role <> 'signer'",
      [requestId],
    );
  }

  private async signerIds(c: Tx, requestId: string): Promise<SignerRow[]> {
    return (await c.query<SignerRow>('SELECT * FROM signers WHERE request_id = $1', [requestId])).rows;
  }

  async setSigners(caller: Caller, id: string, input: unknown) {
    const r = await this.owned(caller.user.id, id);
    if (r.status !== 'draft') return conflict('only a draft takes a new list of signers; use /replace');
    if (!Array.isArray(input) || input.length < 1 || input.length > 30)
      return bad('between 1 and 30 signers');
    const prepared = await this.prepareSigners(input, await this.settings.get());
    await this.db.tx(async (c) => {
      await this.insertSigners(c, id, prepared, await this.signerIds(c, id));
    });
    return this.full((await this.row(id)) as RequestRow, { id: caller.user.id, privileged: true });
  }

  // ---- the fields of a draft ----

  async insertFields(
    c: Tx,
    requestId: string,
    doc: Doc,
    list: unknown[],
    signers: SignerRow[],
  ): Promise<string[]> {
    if (list.length > 500) return bad('at most 500 fields');
    const existing = (
      await c.query<{ id: string }>('SELECT id FROM fields WHERE request_id = $1', [requestId])
    ).rows.map((x) => x.id);
    const keep: string[] = [];
    for (const item of list) {
      const f = asBody(item);
      if (typeof f.kind !== 'string' || !KINDS.includes(f.kind)) return bad('unknown field kind');
      const nums = ['page', 'x', 'y', 'width', 'height'].map((k) => f[k]);
      if (nums.some((n) => typeof n !== 'number' || !Number.isFinite(n)))
        return bad('a field needs page, x, y, width and height');
      const [page, x, y, width, height] = nums as number[];
      const eps = 1e-6;
      if (!Number.isInteger(page) || page < 1 || page > doc.pages) return bad(`page ${page} does not exist`);
      if (x < 0 || y < 0 || width <= 0 || height <= 0 || x + width > 1 + eps || y + height > 1 + eps)
        return bad('a field is outside its page');
      const signer = signers.find((s) => s.id === f.signerId);
      if (!signer) return bad('unknown signer for a field');
      if (signer.role !== 'signer') return bad('a reviewer or a copy recipient has no field');
      const given = typeof f.id === 'string' && existing.includes(f.id) ? f.id : null;
      if (given) {
        keep.push(given);
        await c.query(
          'UPDATE fields SET signer_id=$2, kind=$3, page=$4, x=$5, y=$6, width=$7, height=$8, required=$9, label=$10 WHERE id=$1',
          [
            given,
            signer.id,
            f.kind,
            page,
            x,
            y,
            width,
            height,
            f.required !== false,
            (f.label as string) ?? null,
          ],
        );
      } else {
        const ins = await c.query<{ id: string }>(
          `INSERT INTO fields (request_id, signer_id, kind, page, x, y, width, height, required, label)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
          [
            requestId,
            signer.id,
            f.kind,
            page,
            x,
            y,
            width,
            height,
            f.required !== false,
            (f.label as string) ?? null,
          ],
        );
        keep.push(ins.rows[0].id);
      }
    }
    await c.query('DELETE FROM fields WHERE request_id = $1 AND NOT (id = ANY($2))', [requestId, keep]);
    return keep;
  }

  /** One signature per signer at the end of the last page (the mobile creation, a CRM quote). */
  async placeDefaultFields(c: Tx, requestId: string): Promise<void> {
    const r = (await c.query<RequestRow>('SELECT * FROM requests WHERE id = $1', [requestId])).rows[0];
    const signers = (await this.signerIds(c, requestId)).filter((s) => s.role === 'signer');
    const n = Math.max(signers.length, 1);
    const width = Math.min(0.3, 0.9 / n - 0.02);
    for (const [i, s] of signers.entries()) {
      await c.query(
        `INSERT INTO fields (request_id, signer_id, kind, page, x, y, width, height) VALUES ($1,$2,'signature',$3,$4,0.86,$5,0.07)`,
        [requestId, s.id, r.doc.pages, 0.05 + (i * 0.9) / n, width],
      );
    }
  }

  async setFields(caller: Caller, id: string, input: unknown) {
    const r = await this.owned(caller.user.id, id);
    if (r.status !== 'draft') return conflict('only a draft takes fields');
    if (!Array.isArray(input)) return bad('a list of fields is expected');
    const order = await this.db.tx(async (c) =>
      this.insertFields(c, id, r.doc, input, await this.signerIds(c, id)),
    );
    const saved = await this.fields(id);
    return order.map((fid) => this.fieldView(saved.find((f) => f.id === fid) as FieldRow));
  }

  // ---- changing and deleting a draft ----

  async patch(caller: Caller, id: string, input: unknown) {
    const b = asBody(input);
    const r = await this.owned(caller.user.id, id);
    if (FINISHED.includes(r.status)) return conflict('the request is finished');
    const set: string[] = [];
    const p: unknown[] = [id];
    const add = (col: string, v: unknown) => {
      p.push(v);
      set.push(`${col} = $${p.length}`);
    };
    const now = this.clock.now();
    if (b.dueAt !== undefined) {
      const due = b.dueAt === null ? null : futureDate(b.dueAt, now);
      if (r.status !== 'draft' && (due === null || (r.due_at && due < r.due_at)))
        return bad('a deadline can be extended, never shortened');
      add('due_at', due);
    }
    if (b.reminders !== undefined) add('reminders', JSON.stringify(parseReminders(b.reminders)));
    if (r.status === 'draft') {
      if (b.title !== undefined) {
        if (typeof b.title !== 'string' || !b.title.trim() || b.title.length > 200) return bad('title');
        add('title', b.title.trim());
      }
      if (b.message !== undefined) {
        const m = asBody(b.message);
        if (m.subject !== undefined) add('subject', String(m.subject));
        if (m.body !== undefined) add('body', String(m.body));
      }
      if (b.level !== undefined) {
        if (!this.settings.levelAvailable(String(b.level)))
          coded(422, 'level-unavailable', `the level ${b.level} is not available`);
        add('level', 'simple');
      }
      if (b.amount !== undefined)
        add('amount', b.amount === null ? null : JSON.stringify(parseMoney(b.amount)));
    }
    if (set.length) {
      await this.db.tx(async (c) => {
        await c.query(`UPDATE requests SET ${set.join(', ')} WHERE id = $1`, p);
        if (r.status !== 'draft')
          await this.journal.add(
            c,
            id,
            'request.updated',
            { kind: 'user', userId: caller.user.id, name: caller.user.name },
            { keys: Object.keys(b) },
          );
      });
    }
    return this.full((await this.row(id)) as RequestRow, { id: caller.user.id, privileged: true });
  }

  async deleteDraft(caller: Caller, id: string): Promise<void> {
    const r = await this.owned(caller.user.id, id);
    if (r.status !== 'draft') return conflict('a request that was sent is cancelled, not deleted');
    await this.docs.release(r.doc, r.sender_id);
    await this.db.tx(async (c) => {
      await c.query('DELETE FROM requests WHERE id = $1', [id]);
      await this.outbox.addDeleted(c, this.urns.request(id), caller.user.id);
    });
    await this.access.remove(this.access.requestTuples(id, this.cfg.org, r.sender_id));
  }

  // ---- the lists ----

  async get(caller: Caller, id: string) {
    const r = await this.viewable(caller.user.id, id);
    return this.full(r, await this.viewer(caller.user.id, r));
  }

  /** The signed document and the proof. Reading it as somebody who did not sign is written in the journal. */
  async evidence(caller: Caller, id: string) {
    const r = await this.viewable(caller.user.id, id);
    if (r.status !== 'signed' || !r.evidence) return conflict('the request is not completed');
    const signed = (await this.signers(id)).some((s) => s.user_id === caller.user.id && s.state === 'signed');
    if (!signed)
      await this.journal.note(
        id,
        'evidence.read',
        { kind: 'user', userId: caller.user.id, name: caller.user.name },
        {},
        caller.ip,
      );
    return this.evidenceOf(r);
  }

  async journalOf(caller: Caller, id: string, limit: number, cursor: string | undefined) {
    const r = await this.viewable(caller.user.id, id);
    const v = await this.viewer(caller.user.id, r);
    return this.journal.page({ requestId: id }, limit, cursor, v.privileged);
  }
}

export interface PreparedSigner {
  userId: string | null;
  name: string;
  email: string;
  phone: string | null;
  sourceUrn: string | null;
  role: 'signer' | 'reviewer' | 'copy';
  step: number;
  otpChannel: 'email' | 'sms';
}

export type Tx = {
  query: <R extends import('pg').QueryResultRow = import('pg').QueryResultRow>(
    t: string,
    p?: unknown[],
  ) => Promise<import('pg').QueryResult<R>>;
};

export function futureDate(v: unknown, now: Date): Date {
  const d = typeof v === 'string' ? new Date(v) : null;
  if (!d || Number.isNaN(d.getTime())) return bad('dueAt must be a date-time');
  if (d.getTime() <= now.getTime()) return bad('a deadline in the past');
  return d;
}

export function parseMoney(v: unknown): { amount: number; currency: string } {
  const m = asBody(v);
  if (
    typeof m.amount !== 'number' ||
    m.amount < 0 ||
    typeof m.currency !== 'string' ||
    !/^[A-Z]{3}$/.test(m.currency)
  )
    return bad('amount is { amount, currency }');
  return { amount: m.amount, currency: m.currency };
}

/** The message of a request: a template of the admin, or the subject and body typed. */
function pickTemplate(v: unknown, templates: Array<{ id: string; subject: string; body: string }>) {
  if (!v) return { subject: templates[0]?.subject ?? '', body: templates[0]?.body ?? '' };
  const m = asBody(v) as Body;
  const t = typeof m.templateId === 'string' ? templates.find((x) => x.id === m.templateId) : undefined;
  return {
    subject: typeof m.subject === 'string' ? m.subject : (t?.subject ?? templates[0]?.subject ?? ''),
    body: typeof m.body === 'string' ? m.body : (t?.body ?? templates[0]?.body ?? ''),
  };
}
