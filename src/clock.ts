import { Injectable } from '@nestjs/common';

/** The current moment, replaceable in tests so a reminder or an expiry can be tested on any day. */
@Injectable()
export class Clock {
  private fixed: Date | null = null;

  now(): Date {
    return this.fixed ?? new Date();
  }

  /** Tests only: freeze the clock (null releases it). */
  freeze(at: Date | string | null): void {
    this.fixed = at === null ? null : new Date(at);
  }
}
