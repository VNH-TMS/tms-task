import { Module } from '@nestjs/common';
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
})
export class AppModule {}
