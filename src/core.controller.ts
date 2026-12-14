import { Controller, Get, Query } from '@nestjs/common';
import { type AuthUser, CurrentUser } from '@tunako/nest';
import { Access } from './access';
import { type Caller, CurrentCaller } from './caller';
import { Flow } from './flow.service';
import { Listing } from './listing.service';
import { Settings } from './settings';

/** What the web needs to know, the search Home federates, and the To do list Home shows. */
@Controller()
export class CoreController {
  constructor(
    private readonly access: Access,
    private readonly settings: Settings,
    private readonly flow: Flow,
    private readonly listing: Listing,
  ) {}

  @Get('config')
  async config(@CurrentCaller() c: Caller) {
    const signsForCompany = await this.access.callerHas(c, 'signatory');
    const ceiling = signsForCompany ? await this.flow.ceilingOf(c.user.id) : { amount: null, currency: null };
    return this.settings.config({
      canSend: await this.access.callerHas(c, 'sender'),
      signsForCompany,
      ceiling: ceiling.amount === null ? null : { amount: ceiling.amount, currency: ceiling.currency },
    });
  }

  @Get('search')
  search(@CurrentCaller() c: Caller, @Query() q: Record<string, string | undefined>) {
    return this.listing.search(c, q);
  }

  @Get('todo')
  todo(@CurrentUser() user: AuthUser, @Query('limit') limit?: string) {
    return this.listing.todo(user.id, Math.min(100, Math.max(1, Number(limit ?? 20) || 20)));
  }
}
