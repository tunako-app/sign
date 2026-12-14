import { Injectable } from '@nestjs/common';
import { Db } from '@tunako/nest';
import { Access } from './access';
import type { Caller } from './caller';
import { type RequestRow, Requests } from './requests.service';
import { Urns } from './urns';
import { bad, forbidden } from './util';

const VIEWS = ['to-sign', 'pending', 'completed', 'failed', 'drafts'] as const;
type View = (typeof VIEWS)[number];

/** The dashboard's list and counters, the search and Home's To do list: read only, rights applied in the SQL. */
@Injectable()
export class Listing {
  constructor(
    private readonly db: Db,
    private readonly access: Access,
    private readonly requests: Requests,
    private readonly urns: Urns,
  ) {}

  /** What the caller may see, as a SQL condition on `r` (the table alias), with `$1` the caller. */
  private visible(scope: 'mine' | 'all'): string {
    return scope === 'all'
      ? "(r.status <> 'draft' OR r.sender_id = $1)"
      : `((r.sender_id = $1 OR EXISTS (SELECT 1 FROM signers x WHERE x.request_id = r.id AND x.user_id = $1 AND x.state <> 'replaced'))
          AND (r.status <> 'draft' OR r.sender_id = $1))`;
  }

  private tab(view: View, scope: 'mine' | 'all'): string {
    switch (view) {
      case 'to-sign':
        return `(r.status IN ('sent','in_progress') AND EXISTS (SELECT 1 FROM signers t WHERE t.request_id = r.id AND t.user_id = $1
                  AND t.role IN ('signer','reviewer') AND t.state IN ('waiting','notified','opened')))`;
      case 'pending':
        return `(r.status IN ('sent','in_progress')${scope === 'mine' ? ' AND r.sender_id = $1' : ''})`;
      case 'completed':
        return "r.status = 'signed'";
      case 'failed':
        return "r.status IN ('refused','expired','cancelled')";
      case 'drafts':
        return "(r.status = 'draft' AND r.sender_id = $1)";
    }
  }

  async list(caller: Caller, q: Record<string, string | undefined>) {
    const me = caller.user.id;
    const scope = q.scope === 'all' ? 'all' : 'mine';
    if (scope === 'all' && !(await this.access.isAdmin(me))) return forbidden('administrators only');
    const view = (q.view ?? 'pending') as View;
    if (!VIEWS.includes(view)) return bad('unknown view');
    const limit = Math.min(100, Math.max(1, Number(q.limit ?? 25) || 25));
    const offset = Math.max(0, Number(q.cursor ?? 0) || 0);

    // The to-sign tab is always the caller's own: an admin's "all" scope does not change what is theirs to sign.
    const vis = view === 'to-sign' ? this.visible('mine') : this.visible(scope);
    const where = [vis, this.tab(view, scope)];
    const p: unknown[] = [me];
    // `?` in a condition is replaced by the placeholder of the value just pushed (every `?` gets the same one).
    const add = (sql: string, v: unknown) => {
      p.push(v);
      where.push(sql.replaceAll('?', `$${p.length}`));
    };
    if (q.status) add('r.status = ?', q.status);
    if (q.originUrn) add('r.origin_urn = ?', q.originUrn);
    if (q.fileUrn) add("(r.doc ->> 'fileUrn' = ? OR r.doc ->> 'sourceFileUrn' = ?)", q.fileUrn);
    if (q.since) add('coalesce(r.sent_at, r.created_at) >= ?', q.since);
    if (q.until) add('coalesce(r.sent_at, r.created_at) <= ?', q.until);
    if (q.q) add(this.text(), like(q.q));
    if (q.signer)
      add(
        'EXISTS (SELECT 1 FROM signers g WHERE g.request_id = r.id AND (g.name ILIKE ? OR g.email ILIKE ?))',
        like(q.signer),
      );
    const order =
      view === 'to-sign'
        ? 'r.due_at ASC NULLS LAST, r.id'
        : 'coalesce(r.sent_at, r.created_at) DESC, r.id DESC';
    p.push(limit + 1, offset);
    const { rows } = await this.db.query<RequestRow>(
      `SELECT r.* FROM requests r WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT $${p.length - 1} OFFSET $${p.length}`,
      p,
    );
    const page = rows.slice(0, limit);
    const signers = await this.requests.withSigners(page);
    const items = await Promise.all(
      page.map(async (r) =>
        this.requests.summary(r, signers.get(r.id) ?? [], await this.requests.viewer(me, r)),
      ),
    );
    return {
      items,
      counts: await this.counts(me, scope),
      nextCursor: rows.length > limit ? String(offset + limit) : null,
    };
  }

  private text(): string {
    return '(r.title ILIKE ? OR r.origin_label ILIKE ? OR EXISTS (SELECT 1 FROM signers g WHERE g.request_id = r.id AND (g.name ILIKE ? OR g.email ILIKE ?)))';
  }

  private async counts(me: string, scope: 'mine' | 'all') {
    const mine = this.visible('mine');
    const vis = this.visible(scope);
    const { rows } = await this.db.query<Record<string, string>>(
      `SELECT
         count(*) FILTER (WHERE ${mine} AND ${this.tab('to-sign', scope)}) AS to_sign,
         count(*) FILTER (WHERE ${vis} AND ${this.tab('pending', scope)}) AS pending,
         count(*) FILTER (WHERE ${vis} AND ${this.tab('completed', scope)}) AS completed,
         count(*) FILTER (WHERE ${vis} AND ${this.tab('failed', scope)}) AS failed,
         count(*) FILTER (WHERE ${vis} AND ${this.tab('drafts', scope)}) AS drafts
       FROM requests r`,
      [me],
    );
    const c = rows[0];
    return {
      toSign: +c.to_sign,
      pending: +c.pending,
      completed: +c.completed,
      failed: +c.failed,
      drafts: +c.drafts,
    };
  }

  async search(caller: Caller, q: Record<string, string | undefined>) {
    if (!q.q?.trim()) return bad('q is required');
    const limit = Math.min(100, Math.max(1, Number(q.limit ?? 20) || 20));
    const ids = await this.access.viewableIds(caller.user.id);
    if (!ids.length) return [];
    const { rows } = await this.db.query<RequestRow>(
      `SELECT r.* FROM requests r WHERE r.id = ANY($1) AND r.status <> 'draft' AND ${this.text().replaceAll('?', '$2')}
       ORDER BY coalesce(r.sent_at, r.created_at) DESC LIMIT $3`,
      [ids, like(q.q), limit],
    );
    const signers = await this.requests.withSigners(rows);
    return rows.map((r) => ({
      urn: this.urns.request(r.id),
      title: r.title,
      ...(r.origin_label ? { excerpt: r.origin_label.slice(0, 280) } : {}),
      status: r.status,
      signers: (signers.get(r.id) ?? [])
        .filter((s) => s.state !== 'replaced' && s.role !== 'copy')
        .map((s) => s.name),
      dueAt: r.due_at?.toISOString() ?? null,
    }));
  }

  /** `GET /api/todo`: what waits for the caller to sign, and the requests they sent that are late. */
  async todo(userId: string, limit: number) {
    const mine = await this.db.query<RequestRow>(
      `SELECT r.* FROM requests r WHERE r.status IN ('sent','in_progress') AND EXISTS (SELECT 1 FROM signers s WHERE s.request_id = r.id
         AND s.user_id = $1 AND s.role IN ('signer','reviewer') AND s.state IN ('notified','opened'))
       ORDER BY r.due_at ASC NULLS LAST LIMIT $2`,
      [userId, limit],
    );
    const sent = await this.db.query<RequestRow>(
      "SELECT r.* FROM requests r WHERE r.sender_id = $1 AND r.status IN ('sent','in_progress') ORDER BY r.due_at ASC NULLS LAST",
      [userId],
    );
    const sig = await this.requests.withSigners(sent.rows);
    const late = sent.rows.filter((r) => this.requests.overdue(r, sig.get(r.id) ?? []));
    const items = [
      ...mine.rows.map((r) => ({
        urn: this.urns.request(r.id),
        title: `Signer « ${r.title} »`,
        due: r.due_at?.toISOString() ?? null,
        actions: [] as TodoAction[],
      })),
      ...late.map((r) => ({
        urn: this.urns.request(r.id),
        title: `Relancer pour « ${r.title} », en retard`,
        due: r.due_at?.toISOString() ?? null,
        actions: [
          {
            id: 'remind',
            label: 'Relancer',
            method: 'POST' as const,
            path: `/api/requests/${r.id}/remind`,
            style: 'primary' as const,
          },
        ] as TodoAction[],
      })),
    ].slice(0, limit);
    return { count: mine.rows.length + late.length, items };
  }
}

interface TodoAction {
  id: string;
  label: string;
  method: 'POST';
  path: string;
  style: 'primary';
}

/** A search term as an ILIKE pattern, with `%` `_` and `\` taken literally. */
const like = (term: string) => `%${term.replace(/[%_\\]/g, '\\$&')}%`;
