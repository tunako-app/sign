import { Inject, Injectable } from '@nestjs/common';
import { TUNAKO_CONFIG, type TunakoConfig } from '@tunako/nest';
import { createRemoteJWKSet, jwtVerify } from 'jose';

/**
 * The elevated token of ID's `POST /api/me/step-up/verify` (SIG-017, R-071): checked like any ID token (signature
 * through the JWKS, `iss`, `aud`, `exp`), then `sub` must be the signer and `step_up` exactly the purpose. A token
 * for another request, or the ordinary access token, is refused: it carries no `step_up`.
 */
@Injectable()
export class StepUp {
  private readonly jwks;

  constructor(@Inject(TUNAKO_CONFIG) private readonly cfg: TunakoConfig) {
    this.jwks = createRemoteJWKSet(new URL(cfg.oidcJwksUrl));
  }

  async valid(token: unknown, userId: string, purpose: string): Promise<boolean> {
    if (typeof token !== 'string' || !token) return false;
    try {
      const { payload } = await jwtVerify(token, this.jwks, {
        issuer: this.cfg.oidcIssuer,
        audience: this.cfg.oidcResource,
      });
      return payload.sub === userId && payload.step_up === purpose;
    } catch {
      return false;
    }
  }
}
