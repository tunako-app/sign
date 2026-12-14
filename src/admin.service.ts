import { Injectable, Logger } from '@nestjs/common';
import { Db } from '@tunako/nest';
import { Access } from './access';
import type { Caller } from './caller';
import { Drive } from './clients/drive';
import { Clock } from './clock';
import { Journal } from './journal';
import type { RequestRow } from './requests.service';
import { Settings } from './settings';
import { asBody, type Body, bad, missing } from './util';
import { zip } from './zip';

/** The administration screens: rights and ceilings (SIG-055), the audit (SIG-057), the exports (section 7 of the spec). */
@Injectable()
export class AdminService {
  private readonly log = new Logger('Admin');

  constructor(
    private readonly db: Db,
    private readonly access: Access,
    private readonly journal: Journal,
    private readonly settings: Settings,
    private readonly drive: Drive,
    private readonly clock: Clock,
  ) {}

  // ---- rights ----

  async rights() {
    const senders = new Set(await this.access.membersOf('sender'));
    const signatories = new Set(await this.access.membersOf('signatory'));
    const ids = [...new Set([...senders, ...signatories])];
    if (!ids.length) return [];
    const names = await this.db.query<{ user_id: string; name: string }>(
      'SELECT user_id, name FROM people WHERE user_id = ANY($1)',
      [ids],
    );
    const ceilings = await this.db.query<{ user_id: string; amount: string | null; currency: string | null }>(
      'SELECT * FROM ceilings WHERE user_id = ANY($1)',
      [ids],
    );
    return ids
      .map((id) => this.rightLine(id, senders.has(id), signatories.has(id), names.rows, ceilings.rows))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  private rightLine(
    id: string,
    canSend: boolean,
    signsForCompany: boolean,
    names: Array<{ user_id: string; name: string }>,
    ceilings: Array<{ user_id: string; amount: string | null; currency: string | null }>,
  ) {
    const c = ceilings.find((x) => x.user_id === id);
    return {
      userId: id,
      name: names.find((n) => n.user_id === id)?.name ?? id,
      canSend,
      signsForCompany,
      ceiling: c?.amount == null ? null : { amount: Number(c.amount), currency: c.currency },
    };
  }

  async setCeiling(admin: Caller, userId: string, input: unknown) {
    const b = asBody(input);
    if (!('ceiling' in b)) return bad('ceiling is required (null for none)');
    const senders = await this.access.membersOf('sender');
    const signatories = await this.access.membersOf('signatory');
    if (!senders.includes(userId) && !signatories.includes(userId))
      return missing('that person has neither role');
    if (b.ceiling === null) await this.db.query('DELETE FROM ceilings WHERE user_id = $1', [userId]);
    else {
      const m = asBody(b.ceiling);
      if (
        typeof m.amount !== 'number' ||
        m.amount < 0 ||
        typeof m.currency !== 'string' ||
        !/^[A-Z]{3}$/.test(m.currency)
      )
        return bad('ceiling is { amount, currency }');
      await this.db.query(
        'INSERT INTO ceilings (user_id, amount, currency) VALUES ($1,$2,$3) ON CONFLICT (user_id) DO UPDATE SET amount = $2, currency = $3',
        [userId, m.amount, m.currency],
      );
    }
    await this.journal.note(
      null,
      'rights.changed',
      { kind: 'user', userId: admin.user.id, name: admin.user.name },
      { userId, ceiling: b.ceiling },
    );
    return (await this.rights()).find((r) => r.userId === userId);
  }

  // ---- audit ----

  audit(q: Record<string, string | undefined>) {
    const limit = Math.min(200, Math.max(1, Number(q.limit ?? 50) || 50));
    return this.journal.page(
      { type: q.type, actorId: q.actorId, requestId: q.requestId, from: q.from, to: q.to },
      limit,
      q.cursor,
      true,
    );
  }

  // ---- exports ----

  private view(r: Record<string, unknown>) {
    return {
      id: r.id,
      status: r.status,
      requestCount: r.request_count,
      fileUrn: r.file_urn ?? null,
      error: r.error ?? null,
      createdAt: (r.created_at as Date).toISOString(),
      createdBy: r.created_by,
    };
  }

  async exports() {
    const { rows } = await this.db.query('SELECT * FROM exports ORDER BY created_at DESC LIMIT 100');
    return rows.map((r) => this.view(r));
  }

  async getExport(id: string) {
    const { rows } = /^[0-9a-f-]{36}$/.test(id)
      ? await this.db.query('SELECT * FROM exports WHERE id = $1', [id])
      : { rows: [] };
    return rows[0] ? this.view(rows[0]) : missing('unknown export');
  }

  async createExport(admin: Caller, input: unknown) {
    const b: Body = input === undefined ? {} : asBody(input);
    const status = Array.isArray(b.status) ? b.status.map(String) : ['signed'];
    const { rows } = await this.db.query(
      'INSERT INTO exports (params, created_by) VALUES ($1, $2) RETURNING *',
      [JSON.stringify({ from: b.from ?? null, to: b.to ?? null, status }), admin.user.id],
    );
    await this.journal.note(
      null,
      'export.created',
      { kind: 'user', userId: admin.user.id, name: admin.user.name },
      { status },
    );
    // Runs in the background; the screen polls the job.
    void this.runExport(rows[0].id, admin.user.id, {
      from: b.from as string | undefined,
      to: b.to as string | undefined,
      status,
    });
    return this.view(rows[0]);
  }

  async runExport(
    id: string,
    adminId: string,
    f: { from?: string; to?: string; status: string[] },
  ): Promise<void> {
    try {
      const { rows } = await this.db.query<RequestRow>(
        `SELECT * FROM requests WHERE status = ANY($1) AND coalesce(closed_at, created_at) >= coalesce($2::timestamptz, '-infinity')
           AND coalesce(closed_at, created_at) <= coalesce($3::timestamptz, 'infinity') ORDER BY created_at`,
        [f.status, f.from ?? null, f.to ?? null],
      );
      const auth = (r: RequestRow) => (this.drive.serviceToken ? { actAs: r.sender_id } : { bearer: '' });
      const entries: Array<{ name: string; data: Buffer }> = [];
      for (const r of rows) {
        const dir = `${r.created_at.toISOString().slice(0, 10)} ${r.title.replace(/[\\/:*?"<>|]/g, '_')} (${r.id.slice(0, 8)})`;
        const journal = (await this.journal.page({ requestId: r.id }, 200, undefined, true)).items.reverse();
        entries.push({ name: `${dir}/journal.json`, data: Buffer.from(JSON.stringify(journal, null, 2)) });
        const ev = r.evidence as {
          signedFileUrn?: string;
          proofFileUrn?: string;
          proofJsonFileUrn?: string;
        } | null;
        for (const [urn, name] of [
          [ev?.signedFileUrn, 'signé.pdf'],
          [ev?.proofFileUrn, 'preuve.pdf'],
          [ev?.proofJsonFileUrn, 'preuve.json'],
        ] as const) {
          if (!urn) continue;
          entries.push({
            name: `${dir}/${name}`,
            data: await this.drive.download(auth(r), urn.split(':').slice(-1)[0]),
          });
        }
      }
      const admin = { actAs: adminId } as const;
      const space = await this.drive.personalSpace(this.drive.serviceToken ? admin : { bearer: '' });
      const file = await this.drive.upload(
        this.drive.serviceToken ? admin : { bearer: '' },
        space.id,
        `Export Sign ${this.clock.now().toISOString().slice(0, 10)}.zip`,
        'application/zip',
        zip(entries),
      );
      await this.db.query(
        "UPDATE exports SET status = 'done', request_count = $2, file_urn = $3 WHERE id = $1",
        [id, rows.length, file.urn],
      );
    } catch (err) {
      this.log.warn(`export ${id} failed: ${(err as Error).message}`);
      await this.db.query("UPDATE exports SET status = 'failed', error = $2 WHERE id = $1", [
        id,
        (err as Error).message.slice(0, 300),
      ]);
    }
  }

  /** Settings screen helper: the SMS gateway test. */
  testGateway = (to: string) => this.settings.testGateway(to);
}
