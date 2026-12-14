import { HttpException, Inject, Injectable, Logger } from '@nestjs/common';
import type { EventData } from '@tunako/contracts';
import { Db, Outbox, TUNAKO_CONFIG, type TunakoConfig } from '@tunako/nest';
import type { PoolClient } from 'pg';
import { Access } from './access';
import type { Caller } from './caller';
import { MailClient } from './clients/mail';
import { TasksClient } from './clients/tasks';
import { Clock } from './clock';
import { Documents } from './documents';
import { type Actor, Journal } from './journal';
import { Notifier } from './notify';
import { FINISHED, LIVE, type RequestRow, Requests, type SignerRow } from './requests.service';
import { Sealing } from './sealing.service';
import { Settings } from './settings';
import { Urns } from './urns';
import {
  addMs,
  asBody,
  bad,
  coded,
  conflict,
  DAY,
  forbidden,
  missing,
  randomToken,
  seal,
  sha256,
} from './util';

type Outcome = 'refused' | 'cancelled' | 'expired';

/**
 * Life of a request after the draft: sending, inviting the people of each step in turn, reminders, cancelling,
 * replacing a signer, refusal and expiry, and the hand-over to {@link Sealing} when the last signature is in.
 * Every change of state is one transaction holding the request row, with its journal line and its outbox event.
 */
@Injectable()
export class Flow {
  private readonly log = new Logger('Flow');

  constructor(
    private readonly db: Db,
    private readonly outbox: Outbox,
    private readonly access: Access,
    private readonly requests: Requests,
    private readonly docs: Documents,
    private readonly journal: Journal,
    private readonly settings: Settings,
    private readonly notifier: Notifier,
    private readonly mail: MailClient,
    private readonly tasks: TasksClient,
    private readonly sealing: Sealing,
    private readonly urns: Urns,
    private readonly clock: Clock,
    @Inject(TUNAKO_CONFIG) readonly _cfg: TunakoConfig,
  ) {}

  private actorOf = (c: Caller): Actor => ({ kind: 'user', userId: c.user.id, name: c.user.name });
  private asSender = (r: RequestRow) =>
    ({
      id: 'sender',
      name: r.sender_name,
      email: r.sender_email,
      user_id: r.sender_id,
      internal: true,
    }) as unknown as SignerRow;

  // ---- sending ----

  async send(caller: Caller, id: string) {
    const r = await this.requests.owned(caller.user.id, id);
    if (FINISHED.includes(r.status)) return conflict('the request is finished');
    const viewer = { id: caller.user.id, privileged: true };
    if (r.status !== 'draft') return this.requests.full(r, viewer);
    if (!(await this.access.callerHas(caller, 'sender'))) return forbidden('you lost the sender role');
    const signers = await this.requests.signers(id);
    const fields = await this.requests.fields(id);
    const now = this.clock.now();

    const problems: string[] = [];
    const need = signers.filter((s) => s.role === 'signer');
    if (!need.length) problems.push('no-signer');
    for (const s of need)
      if (!fields.some((f) => f.signer_id === s.id && f.kind === 'signature'))
        problems.push(`no-signature-field:${s.name}`);
    if (r.due_at && r.due_at.getTime() <= now.getTime()) problems.push('past-deadline');
    if (problems.length) coded(422, 'not-ready', 'the request is not ready to be sent', { problems });
    if (!this.settings.levelAvailable(r.level))
      coded(422, 'level-unavailable', 'the level is not available', { problems: ['level-unavailable'] });
    if (await this.ceilingProblem(r, need))
      coded(422, 'ceiling-exceeded', 'a signer for the company may not sign this amount', {
        problems: ['ceiling-exceeded'],
      });

    const validity = (await this.settings.get()).validityDays;
    const sent = await this.db.tx(async (c) => {
      const { rows } = await c.query<RequestRow>(
        `UPDATE requests SET status = 'sent', sent_at = $2, due_at = coalesce(due_at, $3) WHERE id = $1 AND status = 'draft' RETURNING *`,
        [id, now, addMs(now, validity * DAY)],
      );
      if (!rows[0]) return null;
      for (const s of signers.filter((x) => !x.internal && x.role !== 'copy')) {
        const token = randomToken();
        await c.query('UPDATE signers SET token_hash = $2, token_enc = $3 WHERE id = $1', [
          s.id,
          sha256(token),
          seal(token),
        ]);
      }
      await this.journal.add(c, id, 'request.sent', this.actorOf(caller), { signers: signers.length });
      await this.outbox.add(
        c,
        'app.tunako.sign.request.sent',
        this.urns.request(id),
        this.sentData(rows[0], signers),
        caller.user.id,
      );
      return rows[0];
    });
    if (!sent) return this.requests.full((await this.requests.row(id)) as RequestRow, viewer);

    await this.access.write(
      signers.filter((s) => s.user_id).map((s) => this.access.roleTuple(id, s.role, s.user_id as string)),
    );
    await this.docs.shareWith(
      caller,
      r.doc.fileId,
      signers.flatMap((s) => (s.user_id ? [s.user_id] : [])),
    );
    const due = sent.due_at as Date;
    const event = await this.mail.deadlineEvent(
      caller.bearer,
      `Fin de la demande de signature : ${r.title}`,
      due.toISOString().slice(0, 10),
      this.urns.requestUrl(id),
    );
    if (event) await this.db.query('UPDATE requests SET due_event_urn = $2 WHERE id = $1', [id, event]);
    await this.inviteStep(sent);
    return this.requests.full((await this.requests.row(id)) as RequestRow, viewer);
  }

  private sentData(r: RequestRow, signers: SignerRow[]): EventData<'app.tunako.sign.request.sent'> {
    return {
      requestUrn: this.urns.request(r.id),
      title: r.title,
      senderId: r.sender_id,
      fileUrn: r.doc.fileUrn,
      fileVersion: r.doc.version,
      sourceFileUrn: r.doc.sourceFileUrn,
      originUrn: r.origin_urn,
      dueAt: r.due_at?.toISOString() ?? null,
      level: r.level as 'simple',
      signers: signers.map((s) => ({
        name: s.name,
        internal: s.internal,
        userId: s.user_id,
        role: s.role,
        step: s.role === 'copy' ? 1 : s.step,
      })) as EventData<'app.tunako.sign.request.sent'>['signers'],
      refs: [
        { urn: r.doc.fileUrn, rel: 'attachment' as const },
        ...(r.origin_urn ? [{ urn: r.origin_urn, rel: 'source' as const }] : []),
      ],
    };
  }

  /** The ceilings (R-... "contresignature"): the amount against the people who sign for the company. */
  async ceilingProblem(r: RequestRow, signers: SignerRow[]): Promise<boolean> {
    if (!r.amount) return false;
    const company: Array<{ amount: number | null; currency: string | null }> = [];
    for (const s of signers) {
      if (!s.user_id || !(await this.access.userHas(s.user_id, 'signatory'))) continue;
      company.push(await this.ceilingOf(s.user_id));
    }
    if (!company.length || company.some((c) => c.amount === null)) return false;
    const a = r.amount;
    return company.some((c) => c.currency !== a.currency || (c.amount as number) < a.amount);
  }

  async ceilingOf(userId: string): Promise<{ amount: number | null; currency: string | null }> {
    const { rows } = await this.db.query<{ amount: string | null; currency: string | null }>(
      'SELECT amount, currency FROM ceilings WHERE user_id = $1',
      [userId],
    );
    return {
      amount: rows[0]?.amount == null ? null : Number(rows[0].amount),
      currency: rows[0]?.currency ?? null,
    };
  }

  // ---- the people of a step ----

  /** Invites, in the person's turn, everybody of the first step that is not done. Idempotent. */
  async inviteStep(r: RequestRow): Promise<void> {
    const signers = await this.requests.signers(r.id);
    const people = signers.filter((s) => s.role !== 'copy' && s.state !== 'replaced');
    const open = people.filter((s) => !['signed', 'reviewed'].includes(s.state));
    if (!open.length) return;
    const step = Math.min(...open.map((s) => s.step));
    const settings = await this.settings.get();
    const now = this.clock.now();
    for (const s of open.filter((x) => x.step === step && x.state === 'waiting')) {
      const next = r.reminders.maxCount > 0 ? addMs(now, r.reminders.firstAfterDays * DAY) : null;
      const { rowCount } = await this.db.query(
        "UPDATE signers SET state = 'notified', next_reminder_at = $2 WHERE id = $1 AND state = 'waiting'",
        [s.id, next],
      );
      if (!rowCount) continue;
      const sent = await this.notifier.invite(r, s);
      await this.journal.note(r.id, 'signer.notified', { kind: 'system' }, { signer: s.name, mail: sent });
    }
    void settings;
  }

  // ---- reminders ----

  async remind(caller: Caller, id: string, input: unknown) {
    const b = input === undefined ? {} : asBody(input);
    const r = await this.requests.owned(caller.user.id, id);
    if (!LIVE.includes(r.status)) return conflict('the request is not in progress');
    const message = typeof b.message === 'string' ? b.message : undefined;
    if (message && message.length > 2000) return bad('message is too long');
    const only = Array.isArray(b.signerIds) ? (b.signerIds as unknown[]).map(String) : null;
    const targets = (await this.requests.signers(id)).filter(
      (s) => ['notified', 'opened'].includes(s.state) && (!only || only.includes(s.id)),
    );
    const now = this.clock.now();
    const ready = targets.filter(
      (s) => !s.last_manual_reminder_at || now.getTime() - s.last_manual_reminder_at.getTime() >= 600_000,
    );
    if (targets.length && !ready.length)
      throw new HttpException(
        { statusCode: 429, code: 'too-soon', message: 'reminded less than ten minutes ago' },
        429,
        { cause: { retryAfter: 600 } },
      );
    for (const s of ready) {
      const sent = await this.notifier.reminder(r, s, message);
      await this.db.query(
        'UPDATE signers SET last_manual_reminder_at = $2, last_reminder_at = $2 WHERE id = $1',
        [s.id, now],
      );
      await this.journal.note(r.id, 'reminder.sent', this.actorOf(caller), {
        signer: s.name,
        manual: true,
        message: message ?? null,
        mail: sent,
      });
    }
    return { reminded: ready.map((s) => s.id) };
  }

  /** The automatic reminders that are due (called by the job). Returns how many were sent. */
  async autoReminders(): Promise<number> {
    const now = this.clock.now();
    const { rows } = await this.db.query<{ id: string; request_id: string }>(
      `SELECT s.id, s.request_id FROM signers s JOIN requests r ON r.id = s.request_id
       WHERE s.next_reminder_at <= $1 AND s.state IN ('notified','opened') AND r.status IN ('sent','in_progress')
         AND (r.due_at IS NULL OR r.due_at > $1)`,
      [now],
    );
    let n = 0;
    for (const x of rows) {
      const r = (await this.requests.row(x.request_id)) as RequestRow;
      const s = (await this.requests.signers(r.id)).find((y) => y.id === x.id) as SignerRow;
      const count = s.reminders_sent + 1;
      const next = count < r.reminders.maxCount ? addMs(now, r.reminders.everyDays * DAY) : null;
      const { rowCount } = await this.db.query(
        'UPDATE signers SET reminders_sent = $2, last_reminder_at = $3, next_reminder_at = $4 WHERE id = $1 AND next_reminder_at <= $3',
        [s.id, count, now, next],
      );
      if (!rowCount) continue;
      const sent = await this.notifier.reminder(r, { ...s, reminders_sent: count });
      await this.journal.note(
        r.id,
        'reminder.sent',
        { kind: 'system' },
        { signer: s.name, manual: false, count, mail: sent },
      );
      n++;
    }
    return n;
  }

  // ---- ending ----

  async cancel(caller: Caller, id: string, input: unknown) {
    const b = input === undefined ? {} : asBody(input);
    const r = await this.requests.owned(caller.user.id, id);
    const viewer = { id: caller.user.id, privileged: true };
    if (r.status === 'cancelled') return this.requests.full(r, viewer);
    if (!LIVE.includes(r.status)) return conflict('only a request in progress can be cancelled');
    const reason = typeof b.reason === 'string' && b.reason.trim() ? b.reason.trim().slice(0, 1000) : null;
    await this.close(r.id, 'cancelled', reason, this.actorOf(caller), null);
    return this.requests.full((await this.requests.row(id)) as RequestRow, viewer);
  }

  /** Expires every live request whose deadline passed. */
  async expireDue(): Promise<number> {
    const { rows } = await this.db.query<{ id: string }>(
      "SELECT id FROM requests WHERE status IN ('sent','in_progress') AND due_at <= $1",
      [this.clock.now()],
    );
    for (const x of rows) await this.close(x.id, 'expired', null, { kind: 'system' }, null);
    return rows.length;
  }

  /**
   * Ends a request without a signature of everybody. Inside the caller's transaction when `tx` is given (a refusal
   * writes the signer's state in the same one); the side effects (lock, mails, task) run after the commit.
   */
  async close(
    id: string,
    outcome: Outcome,
    reason: string | null,
    actor: Actor,
    refusedBy: { name: string; userId: string | null } | null,
    tx?: PoolClient,
  ): Promise<RequestRow | null> {
    const run = async (c: PoolClient) => {
      const now = this.clock.now();
      const { rows } = await c.query<RequestRow>(
        `UPDATE requests SET status = $2, closed_at = $3, close_reason = $4 WHERE id = $1 AND status IN ('sent','in_progress') RETURNING *`,
        [id, outcome, now, reason],
      );
      const r = rows[0];
      if (!r) return null;
      await c.query(
        'DELETE FROM sessions WHERE signer_id IN (SELECT id FROM signers WHERE request_id = $1)',
        [id],
      );
      await this.journal.add(c, id, `request.${outcome}`, actor, { reason });
      await this.outbox.add(
        c,
        `app.tunako.sign.request.${outcome}` as 'app.tunako.sign.request.refused',
        this.urns.request(id),
        {
          requestUrn: this.urns.request(id),
          title: r.title,
          senderId: r.sender_id,
          outcome,
          reason,
          refusedBy,
          fileUrn: r.doc.fileUrn,
          sourceFileUrn: r.doc.sourceFileUrn,
          originUrn: r.origin_urn,
          closedAt: now.toISOString(),
          refs: [{ urn: r.doc.fileUrn, rel: 'attachment' as const }],
        },
        actor.userId ?? 'system',
      );
      return r;
    };
    const r = tx ? await run(tx) : await this.db.tx(run);
    if (r && !tx) await this.afterClose(r, outcome, reason, refusedBy);
    return r;
  }

  /** The things that leave the database: Drive's lock, the mails, the follow-up task. Never throws. */
  async afterClose(
    r: RequestRow,
    outcome: Outcome,
    reason: string | null,
    refusedBy: { name: string } | null,
  ): Promise<void> {
    try {
      await this.docs.release(r.doc, r.sender_id);
      const closed = { ...r, close_reason: reason } as RequestRow;
      const signers = await this.requests.signers(r.id);
      if (outcome === 'cancelled')
        for (const s of signers.filter(
          (x) => ['waiting', 'notified', 'opened'].includes(x.state) && x.role !== 'copy',
        ))
          await this.notifier.cancelled(closed, s);
      if (outcome === 'refused') {
        const who = refusedBy?.name ?? '';
        for (const s of signers.filter(
          (x) => ['notified', 'opened', 'waiting'].includes(x.state) && x.role !== 'copy',
        ))
          await this.notifier.refused(closed, s, who, reason ?? '');
        await this.notifier.refused(closed, this.asSender(r), who, reason ?? '');
        const made = await this.tasks.createRefusalTask({
          requestId: r.id,
          requestUrn: this.urns.request(r.id),
          assigneeId: r.sender_id,
          title: `Relancer ${who} : signature refusée de « ${r.title} »`,
          description: `Motif : ${reason ?? ''}`,
        });
        if (made) await this.journal.note(r.id, 'task.created', { kind: 'system' }, { for: r.sender_id });
      }
      if (outcome === 'expired')
        await this.notifier.cancelled({ ...closed, close_reason: null }, this.asSender(r));
    } catch (err) {
      this.log.warn(`after closing ${r.id}: ${(err as Error).message}`);
    }
  }

  // ---- replacing a signer ----

  async replace(caller: Caller, id: string, signerId: string, input: unknown) {
    const r = await this.requests.owned(caller.user.id, id);
    if (!LIVE.includes(r.status)) return conflict('the request is not in progress');
    const old = (await this.requests.signers(id)).find((s) => s.id === signerId);
    if (!old) return missing('unknown signer');
    if (['signed', 'reviewed'].includes(old.state) || old.state === 'replaced')
      return conflict('this signer already signed or was replaced');
    const [p] = await this.requests.prepareSigners(
      [{ ...asBody(input), role: old.role, step: old.step }],
      await this.settings.get(),
    );
    const fresh = await this.db.tx(async (c) => {
      await c.query('SELECT 1 FROM requests WHERE id = $1 FOR UPDATE', [id]);
      const token = old.internal || p.userId ? null : randomToken();
      const { rows } = await c.query<{ id: string }>(
        `INSERT INTO signers (request_id, user_id, name, email, phone, source_urn, role, step, position, internal, otp_channel, token_hash, token_enc)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
        [
          id,
          p.userId,
          p.name,
          p.email,
          p.phone,
          p.sourceUrn,
          old.role,
          old.step,
          old.position,
          !!p.userId,
          p.otpChannel,
          token ? sha256(token) : null,
          token ? seal(token) : null,
        ],
      );
      const newId = rows[0].id;
      await c.query('UPDATE fields SET signer_id = $2, value = NULL WHERE signer_id = $1', [old.id, newId]);
      await c.query('DELETE FROM sessions WHERE signer_id = $1', [old.id]);
      await c.query(
        "UPDATE signers SET state = 'replaced', replaced_by = $2, token_hash = NULL, token_enc = NULL, next_reminder_at = NULL WHERE id = $1",
        [old.id, newId],
      );
      await this.journal.add(c, id, 'signer.replaced', this.actorOf(caller), {
        from: old.name,
        to: p.name,
        role: old.role,
        step: old.step,
      });
      return newId;
    });
    const tuples = [];
    if (old.user_id && old.role !== 'copy') tuples.push(this.access.roleTuple(id, old.role, old.user_id));
    await this.access.remove(tuples);
    if (p.userId) {
      await this.access.write([this.access.roleTuple(id, old.role, p.userId)]);
      await this.docs.shareWith(caller, r.doc.fileId, [p.userId]);
    }
    void fresh;
    // The new person is invited when the old one was already (or when the step is the current one).
    await this.inviteStep((await this.requests.row(id)) as RequestRow);
    return this.requests.full((await this.requests.row(id)) as RequestRow, {
      id: caller.user.id,
      privileged: true,
    });
  }

  // ---- moving on ----

  /** After a signature or a review: the next step is invited, or the last signature seals the PDF. */
  async advance(id: string): Promise<void> {
    const r = await this.requests.row(id);
    if (!r || !LIVE.includes(r.status)) return;
    const people = (await this.requests.signers(id)).filter(
      (s) => s.role !== 'copy' && s.state !== 'replaced',
    );
    if (people.every((s) => ['signed', 'reviewed'].includes(s.state))) {
      await this.sealing.complete(r);
      return;
    }
    await this.inviteStep(r);
  }

  /** Requests whose signatures are all in but whose seal failed (Drive down...): tried again by the job. */
  async retrySeals(): Promise<number> {
    const { rows } = await this.db.query<{ id: string }>(
      `SELECT r.id FROM requests r WHERE r.status IN ('sent','in_progress') AND r.evidence IS NULL
         AND NOT EXISTS (SELECT 1 FROM signers s WHERE s.request_id = r.id AND s.role <> 'copy'
                         AND s.state NOT IN ('signed','reviewed','replaced'))
         AND EXISTS (SELECT 1 FROM signers s WHERE s.request_id = r.id AND s.state = 'signed')`,
    );
    for (const x of rows) await this.advance(x.id);
    return rows.length;
  }
}
