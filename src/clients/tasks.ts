import { Inject, Injectable, Logger } from '@nestjs/common';
import { Apps, TUNAKO_CONFIG, type TunakoConfig } from '@tunako/nest';
import { call } from './http';

/** Tasks's `POST /api/tasks`: the follow-up task a refusal gives the sender (R-113). Without Tasks: nothing. */
@Injectable()
export class TasksClient {
  private readonly log = new Logger('TasksClient');
  constructor(
    private readonly apps: Apps,
    @Inject(TUNAKO_CONFIG) private readonly cfg: TunakoConfig,
  ) {}

  async createRefusalTask(t: {
    requestId: string;
    requestUrn: string;
    assigneeId: string;
    title: string;
    description: string;
  }): Promise<boolean> {
    if (!this.apps.isEnabled('tasks') || !process.env.SIGN_SERVICE_TOKEN) return false;
    try {
      await call('Tasks', this.cfg.appUrls.tasks, 'POST', '/api/tasks', {
        headers: { Authorization: `Bearer ${process.env.SIGN_SERVICE_TOKEN}` },
        json: {
          title: t.title,
          description: t.description,
          assigneeId: t.assigneeId,
          source: { app: 'sign', urn: t.requestUrn },
          sourceUrn: t.requestUrn,
          externalKey: `sign-refusal-${t.requestId}`,
        },
      });
      return true;
    } catch (err) {
      this.log.warn(`refusal task not created: ${(err as Error).message}`);
      return false;
    }
  }
}
