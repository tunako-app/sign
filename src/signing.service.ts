import { Injectable } from '@nestjs/common';
import { Db } from '@tunako/nest';
import { Access } from './access';
import type { Caller } from './caller';
import { StepUp } from './clients/stepup';
import { Clock } from './clock';
import { Flow } from './flow.service';
import { SIGNATURE_FONTS, words } from './i18n';
import { type Actor, Journal } from './journal';
import { Notifier } from './notify';
import { FINISHED, type FieldRow, LIVE, type RequestRow, Requests, type SignerRow } from './requests.service';
import { asBody, type Body, bad, coded, conflict, forbidden } from './util';

export interface Payload {
  mark: { mode: 'draw' | 'type' | 'upload'; image?: string; text?: string; font?: string };
  values: Array<{ fieldId: string; text?: string; checked?: boolean; fileUrn?: string }>;
  consent: { accepted: true; acceptedAt?: string; readThrough?: boolean };
}

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

/** What a signer does, for a user of the organization and for an external person alike: validate, record, move on. */
@Injectable()
export class Signing {
  constructor(
    private readonly db: Db,
    private readonly access: Access,
    private readonly requests: Requests,
    private readonly flow: Flow,
    private readonly journal: Journal,
    private readonly stepUp: StepUp,
    private readonly notifier: Notifier,
    private readonly clock: Clock,
  ) {}

  // ---- the internal page ----

  /** The caller's own signer row on a request, by user id; 403 when they are neither signer nor reviewer. */
  async mine(userId: string, r: RequestRow): Promise<SignerRow> {
    const s = (await this.requests.signers(r.id)).find(
      (x) => x.user_id === userId && x.role !== 'copy' && x.state !== 'replaced',
    );
    return s ?? forbidden('you are not a signer or reviewer of this request');
  }

  waitingFor(signers: SignerRow[], me: SignerRow): string[] {
    return signers
      .filter(
        (s) =>
          s.role !== 'copy' &&
          s.state !== 'replaced' &&
          s.step < me.step &&
          !['signed', 'reviewed'].includes(s.state),
      )
      .map((s) => s.name);
  }

  async context(caller: Caller, id: string) {
    const r = (await this.requests.row(id)) ?? forbidden();
    const me = await this.mine(caller.user.id, r);
    if (FINISHED.includes(r.status)) return conflict('the request is finished');
    const signers = await this.requests.signers(id);
    const fields = (await this.requests.fields(id)).filter((f) => f.signer_id === me.id);
    const lang = await this.notifier.lang();
    const v = { id: caller.user.id, privileged: false };
    return {
      requestId: id,
      title: r.title,
      senderName: r.sender_name,
      document: this.requests.documentView(r.doc),
      signer: this.requests.signerView(me, v, r),
      myFields: fields.map((f) => this.requests.fieldView(f)),
      values: fields.filter((f) => f.value).map((f) => ({ fieldId: f.id, ...(f.value as object) })),
      myTurn: LIVE.includes(r.status) && ['notified', 'opened'].includes(me.state),
      waitingFor: this.waitingFor(signers, me),
      dueAt: r.due_at?.toISOString() ?? null,
      stepUpPurpose: `sign:request-${id}`,
      consentText: words(lang).consent,
    };
  }

  async signAsUser(caller: Caller, id: string, input: unknown) {
    const b = asBody(input);
    const r = (await this.requests.row(id)) ?? forbidden();
    const me = await this.mine(caller.user.id, r);
    if (me.role !== 'signer') return forbidden('a reviewer gives an opinion, see /review');
    if (me.state === 'signed') return this.requests.full(r, { id: caller.user.id, privileged: false });
    if (!(await this.stepUp.valid(b.stepUpToken, caller.user.id, `sign:request-${id}`)))
      coded(403, 'step-up-required', 'confirm with your passkey to sign');
    if (await this.overCeiling(r, me))
      coded(422, 'ceiling-exceeded', 'the amount is above what you may sign for the company');
    await this.record(r, me, this.payload(b), 'account-and-passkey', caller.ip, {
      kind: 'user',
      userId: caller.user.id,
      name: caller.user.name,
    });
    return this.requests.full((await this.requests.row(id)) as RequestRow, {
      id: caller.user.id,
      privileged: false,
    });
  }

  /** The caller signs for the company with a ceiling below the amount, and no other signer is unlimited. */
  async overCeiling(r: RequestRow, me: SignerRow): Promise<boolean> {
    if (!r.amount || !me.user_id || !(await this.access.userHas(me.user_id, 'signatory'))) return false;
    return this.flow.ceilingProblem(
      r,
      (await this.requests.signers(r.id)).filter((s) => s.role === 'signer'),
    );
  }

  async refuseAsUser(caller: Caller, id: string, input: unknown) {
    const reason = reasonOf(asBody(input));
    const r = (await this.requests.row(id)) ?? forbidden();
    const me = await this.mine(caller.user.id, r);
    await this.refuse(
      r,
      me,
      reason,
      { kind: 'user', userId: caller.user.id, name: caller.user.name },
      caller.ip,
    );
    return this.requests.full((await this.requests.row(id)) as RequestRow, {
      id: caller.user.id,
      privileged: false,
    });
  }

  async review(caller: Caller, id: string, input: unknown) {
    const b = asBody(input);
    const r = (await this.requests.row(id)) ?? forbidden();
    const me = await this.mine(caller.user.id, r);
    if (me.role !== 'reviewer') return forbidden('only a reviewer reviews');
    if (b.decision !== 'approved' && b.decision !== 'changes_requested')
      return bad('decision is approved or changes_requested');
    const comment = typeof b.comment === 'string' ? b.comment.trim().slice(0, 2000) : '';
    if (b.decision === 'changes_requested' && !comment) return bad('changes_requested needs a comment');
    if (FINISHED.includes(r.status)) return conflict('the request is finished');
    if (!LIVE.includes(r.status) || !['notified', 'opened'].includes(me.state))
      return conflict('it is not your turn');
    await this.db.tx(async (c) => {
      await c.query('SELECT 1 FROM requests WHERE id = $1 FOR UPDATE', [id]);
      await c.query("UPDATE signers SET state = 'reviewed', review = $2 WHERE id = $1", [
        me.id,
        JSON.stringify({ decision: b.decision, comment, at: this.clock.now().toISOString() }),
      ]);
      await c.query("UPDATE requests SET status = 'in_progress' WHERE id = $1 AND status = 'sent'", [id]);
      await this.journal.add(
        c,
        id,
        'signer.reviewed',
        { kind: 'user', userId: caller.user.id, name: caller.user.name },
        { decision: b.decision, comment },
      );
    });
    await this.flow.advance(id);
    return this.requests.full((await this.requests.row(id)) as RequestRow, {
      id: caller.user.id,
      privileged: false,
    });
  }

  // ---- shared by the internal and the public page ----

  payload(b: Body): Payload {
    const m = asBody(b.mark);
    if (m.mode !== 'draw' && m.mode !== 'type' && m.mode !== 'upload')
      return bad('mark.mode is draw, type or upload');
    const mark: Payload['mark'] = { mode: m.mode };
    if (m.image !== undefined) {
      if (typeof m.image !== 'string') return bad('mark.image must be base64');
      const bytes = Buffer.from(m.image, 'base64');
      if (bytes.length > 500 * 1024) return bad('mark.image is over 500 KB');
      if (bytes.length < 8 || !bytes.subarray(0, 4).equals(PNG)) return bad('mark.image must be a PNG');
      mark.image = m.image;
    }
    if (typeof m.text === 'string') mark.text = m.text.slice(0, 100);
    if (typeof m.font === 'string') {
      if (!SIGNATURE_FONTS.includes(m.font)) return bad('unknown signature font');
      mark.font = m.font;
    }
    if (m.mode === 'type' ? !mark.text?.trim() : !mark.image) return bad('the mark is missing');
    const c = asBody(b.consent);
    if (c.accepted !== true) return bad('the consent must be accepted');
    const values = Array.isArray(b.values)
      ? b.values.map((v) => {
          const o = asBody(v);
          if (typeof o.fieldId !== 'string') return bad('a value needs fieldId');
          return {
            fieldId: o.fieldId,
            ...(typeof o.text === 'string' ? { text: o.text.slice(0, 2000) } : {}),
            ...(typeof o.checked === 'boolean' ? { checked: o.checked } : {}),
            ...(typeof o.fileUrn === 'string' ? { fileUrn: o.fileUrn } : {}),
          };
        })
      : [];
    return {
      mark,
      values,
      consent: {
        accepted: true,
        ...(typeof c.acceptedAt === 'string' ? { acceptedAt: c.acceptedAt } : {}),
        ...(typeof c.readThrough === 'boolean' ? { readThrough: c.readThrough } : {}),
      },
    };
  }

  /** The value each field of the signer takes, or a 400 for a required field left empty. */
  fieldValues(
    fields: FieldRow[],
    p: Payload,
    signer: SignerRow,
    now: Date,
    internal: boolean,
  ): Array<[string, object]> {
    const out: Array<[string, object]> = [];
    for (const v of p.values) if (!fields.some((f) => f.id === v.fieldId)) bad('unknown field');
    for (const f of fields) {
      const v = p.values.find((x) => x.fieldId === f.id);
      if (f.kind === 'signature' || f.kind === 'initials') out.push([f.id, { mode: p.mark.mode }]);
      else if (f.kind === 'date') out.push([f.id, { text: now.toISOString().slice(0, 10) }]);
      else if (f.kind === 'name') out.push([f.id, { text: signer.name }]);
      else if (f.kind === 'text') {
        if (f.required && !v?.text?.trim()) bad(`the field ${f.label ?? 'text'} is required`);
        if (v?.text?.trim()) out.push([f.id, { text: v.text }]);
      } else if (f.kind === 'checkbox') {
        if (f.required && v?.checked !== true) bad(`the box ${f.label ?? ''} must be ticked`);
        if (v) out.push([f.id, { checked: v.checked === true }]);
      } else if (f.kind === 'attachment') {
        if (v?.fileUrn && !internal) bad('only users of the organization attach a Drive file');
        if (f.required && !v?.fileUrn) bad('a required attachment is missing');
        if (v?.fileUrn) out.push([f.id, { fileUrn: v.fileUrn }]);
      }
    }
    return out;
  }

  /** Writes a signature. Idempotent: a signer who already signed changes nothing. Then the flow moves on. */
  async record(
    r: RequestRow,
    s: SignerRow,
    p: Payload,
    identity: string,
    ip: string,
    actor: Actor,
  ): Promise<void> {
    if (s.state === 'signed') return;
    if (FINISHED.includes(r.status)) return conflict('the request is finished');
    if (!LIVE.includes(r.status) || !['notified', 'opened'].includes(s.state))
      return conflict('it is not your turn');
    if (s.role !== 'signer') return forbidden('this person does not sign');
    const now = this.clock.now();
    const fields = (await this.requests.fields(r.id)).filter((f) => f.signer_id === s.id);
    const values = this.fieldValues(fields, p, s, now, s.internal);
    const done = await this.db.tx(async (c) => {
      const { rows } = await c.query<RequestRow>('SELECT * FROM requests WHERE id = $1 FOR UPDATE', [r.id]);
      const cur = rows[0];
      const again = (await c.query<SignerRow>('SELECT * FROM signers WHERE id = $1', [s.id])).rows[0];
      if (
        !cur ||
        !LIVE.includes(cur.status) ||
        !again ||
        again.state === 'signed' ||
        !['notified', 'opened'].includes(again.state)
      )
        return false;
      await c.query(
        `UPDATE signers SET state = 'signed', signed_at = $2, mark = $3, consent = $4, ip = $5, identity = $6, next_reminder_at = NULL WHERE id = $1`,
        [
          s.id,
          now,
          JSON.stringify(p.mark),
          JSON.stringify({ ...p.consent, at: now.toISOString() }),
          ip,
          identity,
        ],
      );
      for (const [fieldId, value] of values)
        await c.query('UPDATE fields SET value = $2 WHERE id = $1', [fieldId, JSON.stringify(value)]);
      await c.query("UPDATE requests SET status = 'in_progress' WHERE id = $1 AND status = 'sent'", [r.id]);
      await this.journal.add(
        c,
        r.id,
        'signer.signed',
        actor,
        { signer: s.name, identity, mark: p.mark.mode, readThrough: p.consent.readThrough ?? null },
        ip,
      );
      return true;
    });
    if (done) await this.flow.advance(r.id);
  }

  /** A refusal ends the request: the signer's state, the closing and the event are one transaction. */
  async refuse(r: RequestRow, s: SignerRow, reason: string, actor: Actor, ip: string): Promise<void> {
    if (FINISHED.includes(r.status)) return conflict('the request is finished');
    if (!LIVE.includes(r.status) || !['notified', 'opened'].includes(s.state))
      return conflict('it is not your turn');
    const closed = await this.db.tx(async (c) => {
      await c.query('SELECT 1 FROM requests WHERE id = $1 FOR UPDATE', [r.id]);
      await c.query("UPDATE signers SET state = 'refused', ip = $2, next_reminder_at = NULL WHERE id = $1", [
        s.id,
        ip,
      ]);
      await this.journal.add(c, r.id, 'signer.refused', actor, { signer: s.name, reason }, ip);
      return this.flow.close(r.id, 'refused', reason, actor, { name: s.name, userId: s.user_id }, c);
    });
    if (closed) await this.flow.afterClose(closed, 'refused', reason, { name: s.name });
    else return conflict('the request is finished');
  }
}

export function reasonOf(b: Body): string {
  const reason = typeof b.reason === 'string' ? b.reason.trim() : '';
  if (!reason) return bad('a reason is required');
  return reason.slice(0, 2000);
}
