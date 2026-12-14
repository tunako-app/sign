import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { type Caller, CurrentCaller } from './caller';
import { Flow } from './flow.service';
import { Listing } from './listing.service';
import { Requests } from './requests.service';
import { Signing } from './signing.service';

/** The sender's and the signer's side of the API for a request. Controllers only delegate. */
@Controller('requests')
export class RequestsController {
  constructor(
    private readonly requests: Requests,
    private readonly flow: Flow,
    private readonly listing: Listing,
    private readonly signing: Signing,
  ) {}

  @Get()
  list(@CurrentCaller() c: Caller, @Query() q: Record<string, string | undefined>) {
    return this.listing.list(c, q);
  }

  @Post()
  create(@CurrentCaller() c: Caller, @Body() body: unknown) {
    return this.requests.create(c, body);
  }

  @Get(':id')
  get(@CurrentCaller() c: Caller, @Param('id') id: string) {
    return this.requests.get(c, id);
  }

  @Patch(':id')
  patch(@CurrentCaller() c: Caller, @Param('id') id: string, @Body() body: unknown) {
    return this.requests.patch(c, id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@CurrentCaller() c: Caller, @Param('id') id: string): Promise<void> {
    await this.requests.deleteDraft(c, id);
  }

  @Put(':id/signers')
  setSigners(@CurrentCaller() c: Caller, @Param('id') id: string, @Body() body: unknown) {
    return this.requests.setSigners(c, id, body);
  }

  @Put(':id/fields')
  setFields(@CurrentCaller() c: Caller, @Param('id') id: string, @Body() body: unknown) {
    return this.requests.setFields(c, id, body);
  }

  @Post(':id/send')
  @HttpCode(200)
  send(@CurrentCaller() c: Caller, @Param('id') id: string) {
    return this.flow.send(c, id);
  }

  @Post(':id/remind')
  @HttpCode(200)
  remind(@CurrentCaller() c: Caller, @Param('id') id: string, @Body() body: unknown) {
    return this.flow.remind(c, id, body && Object.keys(body).length ? body : undefined);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  cancel(@CurrentCaller() c: Caller, @Param('id') id: string, @Body() body: unknown) {
    return this.flow.cancel(c, id, body && Object.keys(body).length ? body : undefined);
  }

  @Post(':id/signers/:signerId/replace')
  @HttpCode(200)
  replace(
    @CurrentCaller() c: Caller,
    @Param('id') id: string,
    @Param('signerId') signerId: string,
    @Body() body: unknown,
  ) {
    return this.flow.replace(c, id, signerId, body);
  }

  @Get(':id/journal')
  journal(
    @CurrentCaller() c: Caller,
    @Param('id') id: string,
    @Query('limit') limit?: string,
    @Query('cursor') cursor?: string,
  ) {
    return this.requests.journalOf(c, id, Math.min(200, Math.max(1, Number(limit ?? 50) || 50)), cursor);
  }

  @Get(':id/evidence')
  evidence(@CurrentCaller() c: Caller, @Param('id') id: string) {
    return this.requests.evidence(c, id);
  }

  @Get(':id/signing')
  signingContext(@CurrentCaller() c: Caller, @Param('id') id: string) {
    return this.signing.context(c, id);
  }

  @Post(':id/sign')
  @HttpCode(200)
  sign(@CurrentCaller() c: Caller, @Param('id') id: string, @Body() body: unknown) {
    return this.signing.signAsUser(c, id, body);
  }

  @Post(':id/refuse')
  @HttpCode(200)
  refuse(@CurrentCaller() c: Caller, @Param('id') id: string, @Body() body: unknown) {
    return this.signing.refuseAsUser(c, id, body);
  }

  @Post(':id/review')
  @HttpCode(200)
  review(@CurrentCaller() c: Caller, @Param('id') id: string, @Body() body: unknown) {
    return this.signing.review(c, id, body);
  }
}
