import {
  Injectable,
  Logger,
  OnModuleInit,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Redis } from 'ioredis';
import { PrismaService } from '../prisma/prisma.service.js';

interface MemberRemovedEvent {
  groupId: string;
  userId: string;
  removedBy: string;
  removedAt?: string;
}

interface OwnershipTransferredEvent {
  groupId: string;
  previousOwnerId: string;
  newOwnerId: string;
  transferredAt?: string;
}

interface MemberAddedEvent {
  groupId: string;
  userId: string;
  addedBy?: string;
}

const CHANNEL_MEMBER_ADDED = 'group.member.added';
const CHANNEL_MEMBER_REMOVED = 'group.member.removed';
const CHANNEL_OWNERSHIP_TRANSFERRED = 'group.ownership.transferred';
const NOTIFICATION_SERVICE_URL =
  process.env.NOTIFICATION_SERVICE_URL || 'http://localhost:3040';

@Injectable()
export class GroupEventsSubscriberService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(GroupEventsSubscriberService.name);
  private subscriber: Redis | null = null;
  private readonly internalSecret: string;

  constructor(
    private readonly configService: ConfigService,
    private readonly prisma: PrismaService,
  ) {
    this.internalSecret = process.env.INTERNAL_SECRET || '';
  }

  async onModuleInit(): Promise<void> {
    const redisUrl = this.configService.get<string>('REDIS_URL');
    if (!redisUrl) {
      this.logger.warn(
        'REDIS_URL not configured — group.member.removed task reclamation listener disabled',
      );
      return;
    }

    this.subscriber = new Redis(redisUrl, {
      maxRetriesPerRequest: 3,
      retryStrategy: (times: number) => Math.min(times * 500, 5000),
    });

    this.subscriber.on('connect', () => {
      this.logger.log('Redis subscriber connected for group events');
    });

    this.subscriber.on('error', (err: Error) => {
      this.logger.error(`Redis subscriber error: ${err.message}`);
    });

    this.subscriber.on('message', (channel: string, rawMessage: string) => {
      if (channel === CHANNEL_MEMBER_ADDED) {
        void this.handleMemberAddedMessage(rawMessage);
      } else if (channel === CHANNEL_MEMBER_REMOVED) {
        void this.handleMemberRemovedMessage(rawMessage);
      } else if (channel === CHANNEL_OWNERSHIP_TRANSFERRED) {
        void this.handleOwnershipTransferredMessage(rawMessage);
      }
    });

    try {
      await this.subscriber.subscribe(
        CHANNEL_MEMBER_ADDED,
        CHANNEL_MEMBER_REMOVED,
        CHANNEL_OWNERSHIP_TRANSFERRED,
      );
      this.logger.log(
        `Subscribed to Redis channels "${CHANNEL_MEMBER_ADDED}", "${CHANNEL_MEMBER_REMOVED}", "${CHANNEL_OWNERSHIP_TRANSFERRED}"`,
      );
    } catch (err) {
      this.logger.error(
        `Failed to subscribe to group Redis channels: ${err}`,
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.subscriber) {
      try {
        await this.subscriber.quit();
      } catch {
        this.subscriber.disconnect();
      }
      this.subscriber = null;
    }
  }

  private async handleMemberAddedMessage(rawMessage: string): Promise<void> {
    let payload: MemberAddedEvent;
    try {
      payload = JSON.parse(rawMessage) as MemberAddedEvent;
    } catch (err) {
      this.logger.warn(`Invalid JSON on ${CHANNEL_MEMBER_ADDED}: ${err}`);
      return;
    }

    const { groupId, userId } = payload;
    if (!groupId || !userId) return;

    try {
      const updated = await this.prisma.task.updateMany({
        where: {
          deletedAt: null,
          context: 'group',
          groupId,
          assignedTo: userId,
          executionStatus: 'pending_assignment',
        },
        data: {
          executionStatus: 'todo',
        },
      });
      if (updated.count > 0) {
        this.logger.log(
          `Processed ${CHANNEL_MEMBER_ADDED} (group=${groupId}, user=${userId}): activated ${updated.count} pending_assignment task(s) -> todo`,
        );
      }
    } catch (err) {
      this.logger.error(
        `Failed activating pending_assignment tasks on member add (group=${groupId}, user=${userId}): ${err}`,
      );
    }
  }

  private async handleMemberRemovedMessage(rawMessage: string): Promise<void> {
    let payload: MemberRemovedEvent;
    try {
      payload = JSON.parse(rawMessage) as MemberRemovedEvent;
    } catch (err) {
      this.logger.warn(`Invalid JSON on ${CHANNEL_MEMBER_REMOVED}: ${err}`);
      return;
    }

    const { groupId, userId, removedBy } = payload;
    if (!groupId || !userId) return;

    const reason: 'staff_left' | 'staff_removed' =
      removedBy === userId ? 'staff_left' : 'staff_removed';

    try {
      const result = await this.reclaimMemberTasks(
        groupId,
        userId,
        removedBy || userId,
        reason,
      );
      this.logger.log(
        `Processed ${CHANNEL_MEMBER_REMOVED} (group=${groupId}, user=${userId}, reason=${reason}): reclaimed ${result.reclaimedCount} active task(s)`,
      );
    } catch (err) {
      this.logger.error(
        `Failed reclaiming tasks on member removal (group=${groupId}, user=${userId}): ${err}`,
      );
    }
  }

  private async handleOwnershipTransferredMessage(
    rawMessage: string,
  ): Promise<void> {
    let payload: OwnershipTransferredEvent;
    try {
      payload = JSON.parse(rawMessage) as OwnershipTransferredEvent;
    } catch (err) {
      this.logger.warn(
        `Invalid JSON on ${CHANNEL_OWNERSHIP_TRANSFERRED}: ${err}`,
      );
      return;
    }

    const { groupId, newOwnerId } = payload;
    if (!groupId || !newOwnerId) return;

    try {
      const updated = await this.prisma.task.updateMany({
        where: {
          deletedAt: null,
          context: 'group',
          groupId,
        },
        data: {
          ownerId: newOwnerId,
        },
      });
      this.logger.log(
        `Processed ${CHANNEL_OWNERSHIP_TRANSFERRED} (group=${groupId}, newOwner=${newOwnerId}): transferred ownerId on ${updated.count} group task(s)`,
      );
    } catch (err) {
      this.logger.error(
        `Failed updating task ownerId on ownership transfer (group=${groupId}): ${err}`,
      );
    }
  }

  /**
   * Move all unfinished tasks of the departed/removed member in `groupId`
   * back to the Unassigned Pool (`assignedTo = null`, `executionStatus = 'todo'`)
   * and record full history in `unassigned_tasks` so Leader can assign them to Staff B.
   */
  async reclaimMemberTasks(
    groupId: string,
    departedUserId: string,
    actorId: string,
    reason: 'staff_left' | 'staff_removed',
  ): Promise<{ reclaimedCount: number }> {
    const candidateTasks = await this.prisma.task.findMany({
      where: {
        deletedAt: null,
        context: 'group',
        assignedTo: departedUserId,
        OR: [
          { groupId },
          { parentTask: { groupId, deletedAt: null } },
          {
            parentTask: {
              deletedAt: null,
              parentTask: { groupId, deletedAt: null },
            },
          },
        ],
      },
      include: {
        parentTask: {
          select: {
            id: true,
            ownerId: true,
            parentTaskId: true,
            parentTask: {
              select: { id: true, ownerId: true },
            },
          },
        },
      },
    });

    // Exclude tasks already completed & approved
    const unfinishedTasks = candidateTasks.filter((t) => {
      if (t.taskType === 'individual') {
        return !(
          t.executionStatus === 'done' && t.approvalStatus === 'approved'
        );
      }
      return !(
        t.executionStatus === 'done' &&
        (t.approvalStatus === 'approved' || t.approvalStatus === null)
      );
    });

    const groupScopedTasks = await this.prisma.task.findMany({
      where: {
        deletedAt: null,
        context: 'group',
        taskType: { in: ['group', 'subtask'] },
        OR: [{ groupId }, { parentTask: { groupId, deletedAt: null } }],
      },
      select: { id: true, taskType: true },
    });
    const groupProjectIds = groupScopedTasks
      .filter((t) => t.taskType === 'group')
      .map((t) => t.id);
    const groupSubtaskIds = groupScopedTasks
      .filter((t) => t.taskType === 'subtask')
      .map((t) => t.id);

    const affectedSubtaskIds = new Set<string>();

    await this.prisma.$transaction(async (tx) => {
      // Clean up subtask_members & project_members in this group
      if (groupSubtaskIds.length > 0) {
        await tx.subtaskMember.deleteMany({
          where: {
            userId: departedUserId,
            subtaskId: { in: groupSubtaskIds },
          },
        });
      }

      if (groupProjectIds.length > 0) {
        await tx.projectMember.deleteMany({
          where: {
            userId: departedUserId,
            projectId: { in: groupProjectIds },
          },
        });
      }

      for (const task of unfinishedTasks) {
        await tx.unassignedTask.create({
          data: {
            taskId: task.id,
            groupId,
            reason,
            previousAssigneeId: departedUserId,
          },
        });

        await tx.task.update({
          where: { id: task.id },
          data: {
            assignedTo: null,
            executionStatus: 'todo',
            approvalStatus: null,
            invitationId: null,
            updatedBy: actorId,
          },
        });

        if (task.parentTaskId) {
          affectedSubtaskIds.add(task.parentTaskId);
        }
      }

      // Recompute parent subtask executionStatus if children returned to todo
      for (const subtaskId of affectedSubtaskIds) {
        const siblings = await tx.task.findMany({
          where: {
            parentTaskId: subtaskId,
            taskType: 'individual',
            deletedAt: null,
          },
          select: { executionStatus: true, approvalStatus: true },
        });
        if (siblings.length === 0) continue;

        const allDone = siblings.every(
          (s) =>
            s.executionStatus === 'done' && s.approvalStatus === 'approved',
        );
        const anyActive = siblings.some(
          (s) =>
            s.executionStatus === 'processing' || s.executionStatus === 'done',
        );
        const nextStatus = allDone
          ? 'done'
          : anyActive
            ? 'processing'
            : 'todo';

        await tx.task.update({
          where: { id: subtaskId },
          data: { executionStatus: nextStatus },
        });
      }
    });

    if (unfinishedTasks.length > 0) {
      const first = unfinishedTasks[0]!;
      const projectId =
        first.parentTask?.parentTaskId ||
        first.parentTask?.parentTask?.id ||
        undefined;
      const subtaskId = first.parentTaskId || undefined;
      const ownerId =
        first.parentTask?.parentTask?.ownerId ||
        first.parentTask?.ownerId ||
        first.ownerId;

      if (ownerId) {
        const params = new URLSearchParams();
        if (projectId) params.set('projectId', projectId);
        if (subtaskId) params.set('subtaskId', subtaskId);
        params.set('taskId', first.id);
        const link = `/dashboard/groups/${groupId}?${params.toString()}`;

        void this.notifyOwner({
          userId: ownerId,
          actorId,
          entityId: first.id,
          count: unfinishedTasks.length,
          reason,
          link,
        });
      }
    }

    return { reclaimedCount: unfinishedTasks.length };
  }

  private async notifyOwner(params: {
    userId: string;
    actorId: string;
    entityId: string;
    count: number;
    reason: 'staff_left' | 'staff_removed';
    link: string;
  }): Promise<void> {
    try {
      const actionLabel =
        params.reason === 'staff_left'
          ? 'Thành viên vừa rời nhóm'
          : 'Đã xóa thành viên khỏi nhóm';
      await fetch(`${NOTIFICATION_SERVICE_URL}/notifications`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(this.internalSecret
            ? { 'x-internal-secret': this.internalSecret }
            : {}),
        },
        body: JSON.stringify({
          userId: params.userId,
          domain: 'task',
          triggerType: 'task_unassigned',
          title: 'Công việc chờ phân công lại',
          message: `${actionLabel}: ${params.count} công việc chưa hoàn tất đã chuyển về cột "Chờ xử lý" (Chưa phân công) để giao cho thành viên mới.`,
          entityType: 'task',
          entityId: params.entityId,
          actorId: params.actorId,
          link: params.link,
        }),
      });
    } catch (err) {
      this.logger.warn(`Failed to notify owner of reclaimed tasks: ${err}`);
    }
  }
}
