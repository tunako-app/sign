import { Body, Controller, Get, Headers, HttpCode, Param, Post, Query, Req, Res } from '@nestjs/common';
import { Public } from '@tunako/nest';
import type { Request, Response } from 'express';
import { PublicSigning } from './public.service';
import { clientIp } from './util';

const ip = (req: Request) => clientIp(req as never);

/** `/api/public/sign/{token}`: no bearer, the link is the right. */
@Public()
@Controller('public/sign/:token')
export class PublicController {
  constructor(private readonly pub: PublicSigning) {}

  @Get()
  open(
    @Param('token') token: string,
    @Req() req: Request,
    @Query('lang') lang?: string,
    @Headers('accept-language') accept?: string,
  ) {
    return this.pub.open(token, ip(req), lang, accept);
  }

  @Post('code')
  @HttpCode(202)
  code(
    @Param('token') token: string,
    @Req() req: Request,
    @Body() body: unknown,
    @Headers('accept-language') accept?: string,
  ) {
    return this.pub.sendCode(token, ip(req), body && Object.keys(body).length ? body : undefined, accept);
  }

  @Post('verify')
  @HttpCode(200)
  verify(@Param('token') token: string, @Req() req: Request, @Body() body: unknown) {
    return this.pub.verify(token, ip(req), body);
  }

  @Get('context')
  context(
    @Param('token') token: string,
    @Req() req: Request,
    @Headers('x-sign-session') session?: string,
    @Query('lang') lang?: string,
    @Headers('accept-language') accept?: string,
  ) {
    return this.pub.context(token, session, ip(req), lang, accept);
  }

  @Get('document')
  async document(
    @Param('token') token: string,
    @Req() req: Request,
    @Res() res: Response,
    @Headers('x-sign-session') session?: string,
  ) {
    sendPdf(req, res, await this.pub.document(token, session, ip(req)));
  }

  @Post('sign')
  @HttpCode(200)
  sign(
    @Param('token') token: string,
    @Req() req: Request,
    @Body() body: unknown,
    @Headers('x-sign-session') session?: string,
    @Headers('accept-language') accept?: string,
  ) {
    return this.pub.sign(token, session, ip(req), body, accept);
  }

  @Post('refuse')
  @HttpCode(200)
  refuse(
    @Param('token') token: string,
    @Req() req: Request,
    @Body() body: unknown,
    @Headers('x-sign-session') session?: string,
  ) {
    return this.pub.refuse(token, session, ip(req), body);
  }

  @Get('signed')
  async signed(
    @Param('token') token: string,
    @Req() req: Request,
    @Res() res: Response,
    @Headers('x-sign-session') session?: string,
  ) {
    sendPdf(req, res, await this.pub.signed(token, session, ip(req)));
  }
}

/** A PDF with range support, so a viewer can fetch it page by page. */
function sendPdf(req: Request, res: Response, bytes: Buffer): void {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Cache-Control', 'private, no-store');
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
  if (m && (m[1] || m[2])) {
    const start = m[1] ? Number(m[1]) : Math.max(0, bytes.length - Number(m[2]));
    const end = m[1] && m[2] ? Math.min(Number(m[2]), bytes.length - 1) : bytes.length - 1;
    if (start <= end && start < bytes.length) {
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${bytes.length}`);
      res.setHeader('Content-Length', String(end - start + 1));
      res.end(bytes.subarray(start, end + 1));
      return;
    }
    res.status(416).setHeader('Content-Range', `bytes */${bytes.length}`);
    res.end();
    return;
  }
  res.setHeader('Content-Length', String(bytes.length));
  res.end(bytes);
}
