import { Body, Controller, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { Access } from './access';
import { AdminService } from './admin.service';
import { type Caller, CurrentCaller } from './caller';
import { Settings } from './settings';
import { asBody, bad } from './util';

/** `/api/admin/*`: every call is for an administrator of the organization. */
@Controller('admin')
export class AdminController {
  constructor(
    private readonly access: Access,
    private readonly admin: AdminService,
    private readonly settings: Settings,
  ) {}

  @Get('settings')
  async getSettings(@CurrentCaller() c: Caller) {
    await this.access.requireAdmin(c.user.id);
    return this.settings.view();
  }

  @Put('settings')
  async putSettings(@CurrentCaller() c: Caller, @Body() body: unknown) {
    await this.access.requireAdmin(c.user.id);
    return this.settings.put(c.user.id, body);
  }

  @Get('rights')
  async rights(@CurrentCaller() c: Caller) {
    await this.access.requireAdmin(c.user.id);
    return this.admin.rights();
  }

  @Put('rights/:userId')
  async setCeiling(@CurrentCaller() c: Caller, @Param('userId') userId: string, @Body() body: unknown) {
    await this.access.requireAdmin(c.user.id);
    return this.admin.setCeiling(c, userId, body);
  }

  @Post('sms-gateway/test')
  @HttpCode(204)
  async testSms(@CurrentCaller() c: Caller, @Body() body: unknown): Promise<void> {
    await this.access.requireAdmin(c.user.id);
    const to = asBody(body).to;
    if (typeof to !== 'string' || !to.trim()) return bad('to is required');
    await this.admin.testGateway(to);
  }

  @Get('audit')
  async audit(@CurrentCaller() c: Caller, @Query() q: Record<string, string | undefined>) {
    await this.access.requireAdmin(c.user.id);
    return this.admin.audit(q);
  }

  @Get('exports')
  async exports(@CurrentCaller() c: Caller) {
    await this.access.requireAdmin(c.user.id);
    return this.admin.exports();
  }

  @Post('exports')
  @HttpCode(202)
  async createExport(@CurrentCaller() c: Caller, @Body() body: unknown) {
    await this.access.requireAdmin(c.user.id);
    return this.admin.createExport(c, body && Object.keys(body).length ? body : undefined);
  }

  @Get('exports/:id')
  async getExport(@CurrentCaller() c: Caller, @Param('id') id: string) {
    await this.access.requireAdmin(c.user.id);
    return this.admin.getExport(id);
  }
}
