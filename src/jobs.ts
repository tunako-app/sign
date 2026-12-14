import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { Flow } from './flow.service';

/**
 * The clock of Sign: once a minute, the automatic reminders that are due, the requests whose deadline passed, and the
 * seals that failed and are tried again. No cron and no lock: every step is an idempotent conditional UPDATE, so two
 * replicas ticking together do each thing once. `SIGN_JOBS=off` (the tests) stops the timer; `tick()` is public.
 */
@Injectable()
export class Jobs implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger('Jobs');
  private timer?: NodeJS.Timeout;

  constructor(private readonly flow: Flow) {}

  onApplicationBootstrap(): void {
    if (process.env.SIGN_JOBS === 'off') return;
    this.timer = setInterval(() => void this.tick(), 60_000);
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async tick(): Promise<{ reminders: number; expired: number; retried: number }> {
    try {
      return {
        expired: await this.flow.expireDue(),
        reminders: await this.flow.autoReminders(),
        retried: await this.flow.retrySeals(),
      };
    } catch (err) {
      this.log.error(`tick failed: ${(err as Error).message}`);
      return { reminders: 0, expired: 0, retried: 0 };
    }
  }
}
