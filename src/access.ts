import { Inject, Injectable, Logger } from '@nestjs/common';
import { Db, Fga, TUNAKO_CONFIG, type TunakoConfig, type Tuple } from '@tunako/nest';
import type { Caller } from './caller';
import { forbidden } from './util';

export type SignRole = 'sender' | 'signatory';

/**
 * Who may do what. OpenFGA answers for the request (`signrequest`: sender, signer, reviewer, copy, viewer, and
 * `admin from org`); the two Sign roles (`sign:sender`, `sign:signatory`) come from ID: the `app_roles` claim of
 * the token for the caller, and the groups that give them (`role_teams`, from `id.team.approles.changed`) for
 * anybody else (a signer's ceiling, a company signer).
 */
@Injectable()
export class Access {
  private readonly log = new Logger('Access');
  readonly org: string;

  constructor(
    private readonly fga: Fga,
    private readonly db: Db,
    @Inject(TUNAKO_CONFIG) cfg: TunakoConfig,
  ) {
    this.org = `organization:${cfg.org}`;
  }

  isAdmin = (userId: string) => this.fga.check(`user:${userId}`, 'admin', this.org);
  isMember = (userId: string) => this.fga.check(`user:${userId}`, 'member', this.org);

  async requireAdmin(userId: string): Promise<void> {
    if (!(await this.isAdmin(userId))) forbidden('administrators only');
  }

  /** The caller's role, from the token first, then from the groups. */
  async callerHas(caller: Caller, role: SignRole): Promise<boolean> {
    if (caller.appRoles.includes(`sign:${role}`)) return true;
    return this.userHas(caller.user.id, role);
  }

  async userHas(userId: string, role: SignRole): Promise<boolean> {
    const { rows } = await this.db.query<{ team_id: string }>(
      'SELECT team_id FROM role_teams WHERE role = $1',
      [role],
    );
    for (const r of rows)
      if (await this.fga.check(`user:${userId}`, 'member', `team:${r.team_id}`)) return true;
    return false;
  }

  /** Everybody who has the role through a group, for the admin's rights table. */
  async membersOf(role: SignRole): Promise<string[]> {
    const { rows } = await this.db.query<{ team_id: string }>(
      'SELECT team_id FROM role_teams WHERE role = $1',
      [role],
    );
    const client = await this.fga.ready();
    const users = new Set<string>();
    for (const r of rows) {
      let token: string | undefined;
      do {
        const res = await client.read(
          { object: `team:${r.team_id}`, relation: 'member' },
          { continuationToken: token },
        );
        for (const t of res.tuples) if (t.key.user.startsWith('user:')) users.add(t.key.user.slice(5));
        token = res.continuation_token || undefined;
      } while (token);
    }
    return [...users];
  }

  canView = (userId: string, requestId: string) =>
    this.fga.check(`user:${userId}`, 'viewer', `signrequest:${requestId}`);
  isSender = (userId: string, requestId: string) =>
    this.fga.check(`user:${userId}`, 'sender', `signrequest:${requestId}`);
  viewableIds = (userId: string) => this.fga.listObjects(`user:${userId}`, 'viewer', 'signrequest');

  /** Written AFTER the transaction commits (OpenFGA is not in it); a failure is logged and healed by the next change. */
  async write(tuples: Tuple[]): Promise<void> {
    try {
      await this.fga.write(tuples);
    } catch (err) {
      this.log.error(`could not write ${tuples.length} tuples: ${(err as Error).message}`);
    }
  }

  async remove(tuples: Tuple[]): Promise<void> {
    try {
      await this.fga.delete(tuples);
    } catch (err) {
      this.log.error(`could not delete ${tuples.length} tuples: ${(err as Error).message}`);
    }
  }

  requestTuples(requestId: string, org: string, senderId: string): Tuple[] {
    const object = `signrequest:${requestId}`;
    return [
      { user: `organization:${org}`, relation: 'org', object },
      { user: `user:${senderId}`, relation: 'sender', object },
    ];
  }

  roleTuple(requestId: string, role: 'signer' | 'reviewer' | 'copy', userId: string): Tuple {
    return { user: `user:${userId}`, relation: role, object: `signrequest:${requestId}` };
  }
}
