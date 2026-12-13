import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  NotFoundException,
} from '@nestjs/common';
import type { QueryResult, QueryResultRow } from 'pg';

/** Anything that runs a query: the pool (`Db`) or the client of a transaction. */
export interface Queryable {
  query<R extends QueryResultRow = QueryResultRow>(text: string, params?: unknown[]): Promise<QueryResult<R>>;
}

export const newId = (): string => randomUUID();

export function bad(message: string): never {
  throw new BadRequestException(message);
}
export function forbidden(message = 'not allowed'): never {
  throw new ForbiddenException(message);
}
export function missing(message = 'not found'): never {
  throw new NotFoundException(message);
}
export function conflict(message: string): never {
  throw new ConflictException(message);
}
/** An error with a machine readable `code` next to the message, as the contract's 403/422 bodies have. */
export function coded(status: number, code: string, message: string, extra: object = {}): never {
  throw new HttpException({ statusCode: status, code, message, ...extra }, status);
}

export type Body = Record<string, unknown>;

export function asBody(value: unknown): Body {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return bad('a JSON object is expected');
  return value as Body;
}

export const sha256 = (data: string | Buffer): string => createHash('sha256').update(data).digest('hex');

/** 256 random bits, url safe: a signing link, a session. */
export const randomToken = (): string => randomBytes(32).toString('base64url');

export const MB = 1024 * 1024;
export const DAY = 86_400_000;
export const addMs = (d: Date, ms: number): Date => new Date(d.getTime() + ms);

// ---- secrets at rest: AES-256-GCM with a key from the environment ----

function key(): Buffer {
  const raw = process.env.SIGN_SECRET_KEY;
  if (!raw)
    throw new Error('SIGN_SECRET_KEY is not set (run `npm run dev:env`, or set 32 random bytes in base64)');
  const k = Buffer.from(raw, 'base64');
  if (k.length !== 32) throw new Error('SIGN_SECRET_KEY must be 32 bytes in base64');
  return k;
}

export function seal(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return `${iv.toString('base64')}.${c.getAuthTag().toString('base64')}.${enc.toString('base64')}`;
}

export function unseal(text: string): string {
  const [iv, tag, enc] = text.split('.').map((p) => Buffer.from(p, 'base64'));
  const d = createDecipheriv('aes-256-gcm', key(), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
}

// ---- what a stranger may see of an address or a phone number ----

export function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  return `${local.slice(0, 1)}•••@${domain}`;
}

export function maskPhone(phone: string): string {
  let digits = phone.replace(/\D/g, '');
  if (digits.length < 6) return '••••';
  // A French number is shown the way it is dialled at home: +33 6 12 34 56 78 as 06 .. .. 56 78.
  digits = phone.trim().startsWith('+33') && digits.length === 11 ? `0${digits.slice(2)}` : digits.slice(-10);
  const pairs = digits.match(/.{1,2}/g) ?? [];
  return pairs.map((p, i) => (i === 0 || i >= pairs.length - 2 ? p : '••')).join(' ');
}

export const idOfUrn = (urn: string): string => urn.split(':').slice(-1)[0];

/** The IP of a request, behind the nginx or ingress the Docker image sits behind. */
export function clientIp(req: {
  headers: Record<string, unknown>;
  socket?: { remoteAddress?: string };
}): string {
  const fwd = req.headers['x-forwarded-for'];
  const first = (Array.isArray(fwd) ? fwd[0] : (fwd as string | undefined))?.split(',')[0]?.trim();
  return first || req.socket?.remoteAddress || 'unknown';
}

/** A sliding window rate limiter in memory: enough for one replica, and the contract only asks for "limited". */
export class RateLimiter {
  private hits = new Map<string, number[]>();
  constructor(
    private readonly max: number,
    private readonly windowMs: number,
  ) {}

  /** True when this hit is allowed. */
  hit(key: string, now = Date.now()): boolean {
    const list = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (list.length >= this.max) {
      this.hits.set(key, list);
      return false;
    }
    list.push(now);
    this.hits.set(key, list);
    if (this.hits.size > 10_000) for (const [k, v] of this.hits) if (!v.length) this.hits.delete(k);
    return true;
  }
}
