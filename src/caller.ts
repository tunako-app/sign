import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { AuthUser } from '@tunako/nest';
import { clientIp } from './util';

/** The authenticated person with what the kit's `AuthUser` does not carry: the raw bearer, ID's `app_roles` and `email`. */
export interface Caller {
  user: AuthUser;
  bearer: string;
  appRoles: string[];
  email: string | null;
  ip: string;
}

/**
 * The token was already verified by the kit's global guard; this only reads two more claims out of it. ID puts the
 * roles a group gives in `app_roles` (a list of `<app>:<role>`), which is where `sign:sender` and `sign:signatory` come from.
 */
export const CurrentCaller = createParamDecorator((_d: unknown, ctx: ExecutionContext): Caller => {
  const req = ctx.switchToHttp().getRequest<{ user: AuthUser; headers: Record<string, string> }>();
  const bearer = req.headers.authorization ?? '';
  let claims: { app_roles?: unknown; email?: unknown } = {};
  try {
    claims = JSON.parse(Buffer.from(bearer.split('.')[1] ?? '', 'base64url').toString('utf8'));
  } catch {
    // no readable claims: no extra roles
  }
  return {
    user: req.user,
    bearer,
    appRoles: Array.isArray(claims.app_roles) ? claims.app_roles.filter((r) => typeof r === 'string') : [],
    email: typeof claims.email === 'string' ? claims.email : null,
    ip: clientIp(req as never),
  };
});
