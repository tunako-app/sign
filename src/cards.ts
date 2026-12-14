import { Inject, Injectable } from '@nestjs/common';
import { parseUrn, urnToUrl } from '@tunako/contracts';
import {
  type AuthUser,
  type Card,
  type CardProvider,
  Db,
  Fga,
  ForbiddenRefError,
  MissingRefError,
  TUNAKO_CONFIG,
  type TunakoConfig,
} from '@tunako/nest';

const UUID = /^[0-9a-f-]{36}$/;

/**
 * The card of `sign:signrequest`: the title, the state and the progress ("1 sur 2 ont signé"). OpenFGA answers first, so
 * a person who may not view a request learns nothing, not even that it exists. The kit builds this class in its own
 * module, hence only kit providers in the constructor.
 */
@Injectable()
export class SignCards implements CardProvider {
  constructor(
    private readonly db: Db,
    private readonly fga: Fga,
    @Inject(TUNAKO_CONFIG) private readonly cfg: TunakoConfig,
  ) {}

  async describe(urn: string, user: AuthUser): Promise<Card> {
    const p = parseUrn(urn);
    if (p?.type !== 'signrequest') throw new MissingRefError();
    if (!(await this.fga.check(`user:${user.id}`, 'viewer', `signrequest:${p.id}`)))
      throw new ForbiddenRefError();
    const { rows } = UUID.test(p.id)
      ? await this.db.query<{ title: string; status: string; needed: string; signed: string }>(
          `SELECT r.title, r.status,
             (SELECT count(*) FROM signers s WHERE s.request_id = r.id AND s.role = 'signer' AND s.state <> 'replaced') AS needed,
             (SELECT count(*) FROM signers s WHERE s.request_id = r.id AND s.role = 'signer' AND s.state = 'signed') AS signed
           FROM requests r WHERE r.id = $1`,
          [p.id],
        )
      : { rows: [] };
    const r = rows[0];
    if (!r) throw new MissingRefError();
    return {
      urn,
      app: 'sign',
      type: 'signrequest',
      title: r.title,
      subtitle: `${r.signed} sur ${r.needed} ont signé`,
      state: r.status,
      url: urnToUrl(urn, this.cfg.appUrls.sign),
    };
  }
}
