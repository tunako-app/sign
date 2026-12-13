import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Response } from 'express';
import { UpstreamError } from './clients/http';

/**
 * Turns what Nest does not answer by itself into an answer: `Retry-After` on a 429, and a 502 in our own words
 * when Drive, Docs or the sealer refuses something (never their text, never their address).
 */
@Catch(HttpException, UpstreamError)
export class SignExceptionFilter implements ExceptionFilter {
  private readonly log = new Logger('Errors');

  catch(err: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    if (err instanceof HttpException) {
      const retry = (err.cause as { retryAfter?: number } | undefined)?.retryAfter;
      if (retry) res.setHeader('Retry-After', String(retry));
      const body = err.getResponse();
      res
        .status(err.getStatus())
        .json(typeof body === 'string' ? { statusCode: err.getStatus(), message: body } : body);
      return;
    }
    const e = err as UpstreamError;
    this.log.error(`${e.app} answered ${e.status}: ${e.message}`);
    res
      .status(HttpStatus.BAD_GATEWAY)
      .json({ statusCode: 502, error: 'upstream', message: `${e.app} refused the request` });
  }
}
