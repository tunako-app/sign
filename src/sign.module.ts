import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { Access } from './access';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';
import { DocsClient } from './clients/docs';
import { Drive } from './clients/drive';
import { MailClient } from './clients/mail';
import { Sealer } from './clients/sealer';
import { SmsClient } from './clients/sms';
import { StepUp } from './clients/stepup';
import { TasksClient } from './clients/tasks';
import { Clock } from './clock';
import { InboundConsumers } from './consumers';
import { CoreController } from './core.controller';
import { Directory } from './directory';
import { Documents } from './documents';
import { SignExceptionFilter } from './filters';
import { Flow } from './flow.service';
import { Jobs } from './jobs';
import { Journal } from './journal';
import { Listing } from './listing.service';
import { Notifier } from './notify';
import { PublicController } from './public.controller';
import { PublicSigning } from './public.service';
import { RequestsController } from './requests.controller';
import { Requests } from './requests.service';
import { Sealing } from './sealing.service';
import { Settings } from './settings';
import { Signing } from './signing.service';
import { Urns } from './urns';

@Module({
  controllers: [CoreController, RequestsController, PublicController, AdminController],
  providers: [
    { provide: APP_FILTER, useClass: SignExceptionFilter },
    Clock,
    Urns,
    Journal,
    Drive,
    DocsClient,
    MailClient,
    TasksClient,
    Sealer,
    SmsClient,
    StepUp,
    Access,
    Directory,
    Settings,
    Documents,
    Notifier,
    Requests,
    Sealing,
    Flow,
    Signing,
    PublicSigning,
    Listing,
    AdminService,
    InboundConsumers,
    Jobs,
  ],
  exports: [Clock, Jobs, Flow, Settings, Access, Directory],
})
export class SignModule {}
