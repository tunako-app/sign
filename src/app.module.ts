import { join } from 'node:path';
import { Module } from '@nestjs/common';
import { TunakoModule } from '@tunako/nest';
import { SignCards } from './cards';
import { SignModule } from './sign.module';

@Module({
  imports: [
    TunakoModule.forRoot({
      app: 'sign',
      migrationsDir: join(__dirname, '..', 'migrations'),
      cards: SignCards,
    }),
    SignModule,
  ],
})
export class AppModule {}
