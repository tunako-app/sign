import { Injectable } from '@nestjs/common';
import { Db } from '@tunako/nest';
import type { Queryable } from './util';

export type Actor =
  | { kind: 'user'; userId: string; name?: string }
  | { kind: 'external'; name: string; userId?: null }
  | { kind: 'drive' | 'system'; name?: string; userId?: null };

export const SYSTEM: Actor = { kind: 'system', name: 'Sign' };

export interface JournalRow {
  id: string;
  at: Date;
  type: string;
  actor: Actor;
  request_id: string | null;
  ip: string | null;
  detail: Record<string, unknown>;
}

/** The append only journal: creation, sending, each opening, signatures, reminders... A trigger refuses any change. */
@Injectable()
export class Journal {
  constructor(private readonly db: Db) {}

  async add(
    q: Queryable,
    requestId: string | null,
    type: string,
    actor: Actor,
    detail: Record<string, unknown> = {},
    ip: string | null = null,
  ): Promise<void> {
    await q.query('INSERT INTO journal (request_id, type, actor, ip, detail) VALUES ($1, $2, $3, $4, $5)', [
      requestId,
      type,
      JSON.stringify(actor),
      ip,
      JSON.stringify(detail),
    ]);
  }

  /** Same as {@link add} outside a transaction (a failure of a mail, a download of a proof). */
  note = (
    requestId: string | null,
    type: string,
    actor: Actor,
    detail: Record<string, unknown> = {},
    ip: string | null = null,
  ) => this.add(this.db, requestId, type, actor, detail, ip);

  /** A page, latest first. `showIp` is for the sender and the admins only. */
  async page(
    where: {
      requestId?: string;
      type?: string;
      actorId?: string;
      from?: string;
      to?: string;
      adminOnly?: boolean;
    },
    limit: number,
    cursor: string | undefined,
    showIp: boolean,
  ) {
    const w: string[] = [];
    const p: unknown[] = [];
    const add = (sql: string, v: unknown) => {
      p.push(v);
      w.push(sql.replace('?', `$${p.length}`));
    };
    if (where.requestId) add('request_id = ?', where.requestId);
    if (where.type) add('type = ?', where.type);
    if (where.actorId) add("actor ->> 'userId' = ?", where.actorId);
    if (where.from) add('at >= ?', where.from);
    if (where.to) add('at <= ?', where.to);
    if (cursor) add('id < ?', Number(cursor));
    p.push(limit + 1);
    const { rows } = await this.db.query<JournalRow>(
      `SELECT id::text, at, type, actor, request_id, ip, detail FROM journal ${w.length ? `WHERE ${w.join(' AND ')}` : ''}
       ORDER BY id DESC LIMIT $${p.length}`,
      p,
    );
    const items = rows.slice(0, limit).map((r) => ({
      id: r.id,
      at: r.at.toISOString(),
      type: r.type,
      actor: r.actor,
      requestId: r.request_id,
      ...(showIp ? { ip: r.ip } : {}),
      detail: r.detail,
    }));
    return { items, nextCursor: rows.length > limit ? rows[limit - 1].id : null };
  }
}
