import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { EventData, TunakoEvent } from '@tunako/contracts';
import { Events } from '@tunako/nest';
import type { PoolClient } from 'pg';
import { Directory } from './directory';
import { Journal, SYSTEM } from './journal';
import { idOfUrn } from './util';

export const INBOUND_DURABLE = 'sign-inbound';

/**
 * What the other apps tell Sign. ID: a user is known (their name and address for the directory), a user is disabled (the
 * pending signer is flagged `unavailable`, the sender replaces them), a group's app roles changed (the two Sign
 * roles). Each handler runs in the kit's inbox transaction and is idempotent anyway.
 */
@Injectable()
export class InboundConsumers implements OnModuleInit {
  constructor(
    private readonly events: Events,
    private readonly directory: Directory,
    private readonly journal: Journal,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.events.subscribe({
      durable: INBOUND_DURABLE,
      subjects: [
        'app.tunako.id.user.created',
        'app.tunako.id.user.disabled',
        'app.tunako.id.team.approles.changed',
      ],
      handler: (e, tx) => this.handle(e, tx),
    });
  }

  async handle(event: TunakoEvent, tx: PoolClient): Promise<void> {
    switch (event.type) {
      case 'app.tunako.id.user.created': {
        const d = event.data as EventData<'app.tunako.id.user.created'>;
        await this.directory.remember(d.userId, d.name, d.email ?? null);
        return;
      }
      case 'app.tunako.id.user.disabled':
        return this.disabled((event.data as EventData<'app.tunako.id.user.disabled'>).userId, tx);
      case 'app.tunako.id.team.approles.changed':
        return this.roles(event.data as EventData<'app.tunako.id.team.approles.changed'>, tx);
      default:
    }
  }

  private async disabled(userId: string, tx: PoolClient): Promise<void> {
    await tx.query('UPDATE people SET disabled = true WHERE user_id = $1', [userId]);
    const { rows } = await tx.query<{ id: string; request_id: string; name: string }>(
      `UPDATE signers s SET state = 'unavailable' FROM requests r
       WHERE s.request_id = r.id AND s.user_id = $1 AND r.status IN ('sent','in_progress') AND s.role <> 'copy'
         AND s.state IN ('waiting','notified','opened') RETURNING s.id, s.request_id, s.name`,
      [userId],
    );
    for (const s of rows)
      await this.journal.add(tx, s.request_id, 'signer.unavailable', SYSTEM, { signer: s.name });
  }

  private async roles(d: EventData<'app.tunako.id.team.approles.changed'>, tx: PoolClient): Promise<void> {
    const team = idOfUrn(d.teamUrn);
    await tx.query('DELETE FROM role_teams WHERE team_id = $1', [team]);
    for (const r of d.appRoles) {
      if (r.app !== 'sign') continue;
      const role = r.role.replace(/^sign:/, '');
      if (role === 'sender' || role === 'signatory')
        await tx.query('INSERT INTO role_teams (team_id, role) VALUES ($1,$2) ON CONFLICT DO NOTHING', [
          team,
          role,
        ]);
    }
  }
}
