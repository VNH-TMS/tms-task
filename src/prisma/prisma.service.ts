import 'dotenv/config';
import { Injectable, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../../generated/prisma/client.js';

@Injectable()
export class PrismaService implements OnModuleInit, OnModuleDestroy {
  public client: InstanceType<typeof PrismaClient>;

  constructor() {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      throw new Error('DATABASE_URL environment variable is not set');
    }

    const adapter = new PrismaPg({ connectionString });
    this.client = new PrismaClient({ adapter });
  }

  async onModuleInit() {
    await this.client.$connect();
  }

  async onModuleDestroy() {
    await this.client.$disconnect();
  }

  // Proxy getters for direct model access: this.prisma.task, this.prisma.unassignedTask, etc.
  get task() {
    return this.client.task;
  }

  get unassignedTask() {
    return this.client.unassignedTask;
  }

  get taskComment() {
    return this.client.taskComment;
  }

  get approvalAuditLog() {
    return this.client.approvalAuditLog;
  }

  get subtaskMember() {
    return this.client.subtaskMember;
  }

  get taskProposal() {
    return this.client.taskProposal;
  }

  get projectMember() {
    return this.client.projectMember;
  }

  get adminAuditLog() {
    return this.client.adminAuditLog;
  }

  get $transaction() {
    return this.client.$transaction.bind(this.client);
  }

  get $queryRaw() {
    return this.client.$queryRaw.bind(this.client);
  }
}
