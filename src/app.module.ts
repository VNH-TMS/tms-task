import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { InternalSecretGuard } from './auth/internal-secret.guard.js';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { PrismaModule } from './prisma/prisma.module.js';
import { TaskModule } from './task/task.module.js';

@Module({
  imports: [
    // Load .env file
    ConfigModule.forRoot({
      isGlobal: true,
    }),
    // Enable cron jobs
    ScheduleModule.forRoot(),
    // Database
    PrismaModule,
    // Features
    TaskModule,
  ],
  providers: [{ provide: APP_GUARD, useClass: InternalSecretGuard }],
})
export class AppModule {}
