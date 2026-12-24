import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Logger,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { GroupAccessService } from './group-access.service.js';
import { CreateProposalDto, ReviewProposalDto } from './dto/index.js';

const NOTIFICATION_SERVICE_URL =
  process.env.NOTIFICATION_SERVICE_URL || 'http://localhost:3040';

@Injectable()
export class ProposalService {
  private readonly logger = new Logger(ProposalService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly groupAccess: GroupAccessService,
  ) {}

  private normalizeProposalType(raw: string): 'subtask' | 'individual' {
    if (raw === 'new_subtask' || raw === 'subtask') return 'subtask';
    if (raw === 'new_individual' || raw === 'individual') return 'individual';
    throw new BadRequestException(`Loại đề xuất không hợp lệ: ${raw}`);
  }

  private buildDeepLink(
    groupId: string,
    params?: { projectId?: string | null; subtaskId?: string | null; taskId?: string | null },
  ): string {
    const qs = new URLSearchParams();
    if (params?.projectId) qs.set('projectId', params.projectId);
    if (params?.subtaskId) qs.set('subtaskId', params.subtaskId);
    if (params?.taskId) qs.set('taskId', params.taskId);
    const query = qs.toString();
    return query
      ? `/dashboard/groups/${groupId}?${query}`
      : `/dashboard/groups/${groupId}`;
  }

  private async sendNotification(payload: {
    userId: string;
    triggerType: string;
    title: string;
    message: string;
    entityType?: string;
    entityId?: string;
    actorId?: string;
    link?: string;
  }) {
    try {
      const res = await fetch(`${NOTIFICATION_SERVICE_URL}/notifications`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-internal-secret': process.env.INTERNAL_SECRET || '',
        },
        body: JSON.stringify({
          userId: payload.userId,
          triggerType: payload.triggerType,
          recipientScope: 'individual',
          title: payload.title,
          message: payload.message,
          entityType: payload.entityType || 'task_proposal',
          entityId: payload.entityId,
          actorId: payload.actorId,
          link: payload.link,
        }),
      });
      if (!res.ok) {
        this.logger.warn(`Notification send failed: ${res.status}`);
      }
    } catch (err) {
      this.logger.warn(`Notification service unreachable: ${err}`);
    }
  }

  /**
   * Create a new task proposal
   */
  async createProposal(dto: CreateProposalDto) {
    if (!dto.proposedBy) {
      throw new BadRequestException('proposedBy is required');
    }
    const groupInfo = await this.groupAccess.assertGroupMember(
      dto.proposedBy,
      dto.groupId,
    );

    const normalizedType = this.normalizeProposalType(dto.proposalType);
    const targetParentId = dto.parentTaskId || dto.targetParentId || null;

    let resolvedProjectId: string | null = null;
    if (targetParentId) {
      const parent = await this.prisma.task.findUnique({
        where: { id: targetParentId },
        select: { id: true, groupId: true, taskType: true, parentTaskId: true, deletedAt: true },
      });
      if (!parent || parent.deletedAt !== null || parent.groupId !== dto.groupId) {
        throw new BadRequestException('Dự án hoặc hạng mục cha không hợp lệ trong nhóm này');
      }
      if (normalizedType === 'subtask' && parent.taskType !== 'group') {
        throw new BadRequestException('Đề xuất Task chung phải gắn với một Dự án');
      }
      if (normalizedType === 'individual' && parent.taskType !== 'subtask') {
        throw new BadRequestException('Đề xuất Task cá nhân phải gắn với một Task chung');
      }
      resolvedProjectId =
        parent.taskType === 'group' ? parent.id : parent.parentTaskId;
    }

    const startDate = dto.startDate ? new Date(dto.startDate) : null;
    const dueDate = dto.dueDate ? new Date(dto.dueDate) : null;
    if (startDate && dueDate && dueDate.getTime() < startDate.getTime()) {
      throw new BadRequestException(
        'Ngày kết thúc (deadline) không được nhỏ hơn ngày bắt đầu',
      );
    }

    const proposal = await this.prisma.taskProposal.create({
      data: {
        groupId: dto.groupId,
        proposedBy: dto.proposedBy,
        title: dto.title.trim(),
        description: dto.description?.trim() || null,
        proposalType: normalizedType,
        parentTaskId: targetParentId,
        startDate,
        dueDate,
        status: 'pending',
      },
    });

    if (groupInfo.ownerId && groupInfo.ownerId !== dto.proposedBy) {
      await this.sendNotification({
        userId: groupInfo.ownerId,
        triggerType: 'TASK_PROPOSAL_RECEIVED',
        title: 'Có đề xuất công việc mới',
        message: `Thành viên vừa đề xuất ${
          normalizedType === 'subtask' ? 'hạng mục' : 'công việc'
        }: "${proposal.title}"`,
        entityType: 'task_proposal',
        entityId: proposal.id,
        actorId: dto.proposedBy,
        link: this.buildDeepLink(dto.groupId, { projectId: resolvedProjectId }),
      });
    }

    return proposal;
  }

  /**
   * Get all proposals for a group
   */
  async getProposalsByGroup(userId: string, groupId: string, status?: string) {
    await this.groupAccess.assertGroupMember(userId, groupId);
    const where: Record<string, unknown> = { groupId };
    if (status) {
      where.status = status;
    }

    return this.prisma.taskProposal.findMany({
      where,
      orderBy: { createdAt: 'desc' },
    });
  }

  /**
   * Get proposals by a specific user
   */
  async getProposalsByUser(callerId: string, userId: string) {
    if (callerId !== userId) {
      throw new ForbiddenException('Cannot read proposals of another user');
    }
    return this.prisma.taskProposal.findMany({
      where: { proposedBy: userId },
      orderBy: { createdAt: 'desc' },
    });
  }

  /**
   * Get a single proposal by ID
   */
  async getProposalById(userId: string, proposalId: string) {
    const proposal = await this.prisma.taskProposal.findUnique({
      where: { id: proposalId },
      include: { resultTask: true },
    });

    if (!proposal) {
      throw new NotFoundException('Proposal not found');
    }

    await this.groupAccess.assertGroupMember(userId, proposal.groupId);
    return proposal;
  }

  /**
   * Review (approve/reject) a proposal
   * Only group owner can review proposals.
   * If approved, creates the corresponding task automatically.
   */
  async reviewProposal(proposalId: string, dto: ReviewProposalDto) {
    if (!dto.reviewedBy) {
      throw new BadRequestException('reviewedBy is required');
    }
    const decision = dto.decision || dto.action;
    if (decision !== 'approved' && decision !== 'rejected') {
      throw new BadRequestException('decision phải là approved hoặc rejected');
    }

    const proposal = await this.prisma.taskProposal.findUnique({
      where: { id: proposalId },
    });

    if (!proposal) {
      throw new NotFoundException('Không tìm thấy đề xuất công việc');
    }

    await this.groupAccess.assertGroupOwner(dto.reviewedBy, proposal.groupId);

    if (proposal.status !== 'pending') {
      throw new BadRequestException('Đề xuất này đã được xét duyệt trước đó');
    }

    if (decision === 'rejected') {
      const updated = await this.prisma.taskProposal.update({
        where: { id: proposalId },
        data: {
          status: 'rejected',
          reviewedBy: dto.reviewedBy,
          reviewedAt: new Date(),
          feedback: dto.feedback?.trim() || null,
        },
      });

      await this.sendNotification({
        userId: proposal.proposedBy,
        triggerType: 'TASK_PROPOSAL_REJECTED',
        title: 'Đề xuất công việc bị từ chối',
        message: dto.feedback?.trim()
          ? `Đề xuất "${proposal.title}" đã bị từ chối. Lý do: ${dto.feedback.trim()}`
          : `Đề xuất "${proposal.title}" đã bị từ chối.`,
        entityType: 'task_proposal',
        entityId: proposalId,
        actorId: dto.reviewedBy,
        link: `/dashboard/groups/${proposal.groupId}`,
      });

      return updated;
    }

    const normalizedType = this.normalizeProposalType(proposal.proposalType);
    let resultTask: { id: string } | null = null;
    let notifyLink = `/dashboard/groups/${proposal.groupId}`;

    if (normalizedType === 'subtask') {
      const groupTask = proposal.parentTaskId
        ? await this.prisma.task.findFirst({
            where: {
              id: proposal.parentTaskId,
              groupId: proposal.groupId,
              taskType: 'group',
              deletedAt: null,
            },
          })
        : await this.prisma.task.findFirst({
            where: {
              groupId: proposal.groupId,
              taskType: 'group',
              deletedAt: null,
            },
            orderBy: { createdAt: 'asc' },
          });

      if (!groupTask) {
        throw new BadRequestException(
          'Không tìm thấy Dự án để gắn Task chung được đề xuất. Hãy tạo Dự án trước.',
        );
      }

      const existingSubtasks = await this.prisma.task.findMany({
        where: {
          parentTaskId: groupTask.id,
          taskType: 'subtask',
          deletedAt: null,
        },
        orderBy: { orderIndex: 'desc' },
        take: 1,
      });
      const nextOrderIndex = (existingSubtasks[0]?.orderIndex ?? 0) + 1;

      resultTask = await this.prisma.task.create({
        data: {
          title: proposal.title,
          description: proposal.description,
          context: 'group',
          taskType: 'subtask',
          ownerId: dto.reviewedBy,
          groupId: proposal.groupId,
          parentTaskId: groupTask.id,
          requiresEvidence: false,
          orderIndex: nextOrderIndex,
          startDate: proposal.startDate ?? null,
          dueDate: proposal.dueDate ?? null,
          executionStatus: 'todo',
          createdBy: proposal.proposedBy,
        },
      });

      notifyLink = this.buildDeepLink(proposal.groupId, {
        projectId: groupTask.id,
        subtaskId: resultTask.id,
      });
    } else {
      const subtask = proposal.parentTaskId
        ? await this.prisma.task.findFirst({
            where: {
              id: proposal.parentTaskId,
              groupId: proposal.groupId,
              taskType: 'subtask',
              deletedAt: null,
            },
          })
        : await this.prisma.task.findFirst({
            where: {
              groupId: proposal.groupId,
              taskType: 'subtask',
              deletedAt: null,
            },
            orderBy: { createdAt: 'asc' },
          });

      if (!subtask) {
        throw new BadRequestException(
          'Không tìm thấy Task chung (hạng mục cha). Vui lòng tạo Task chung trước khi duyệt Task cá nhân.',
        );
      }

      resultTask = await this.prisma.$transaction(async (tx) => {
        if (subtask.parentTaskId) {
          await tx.projectMember.upsert({
            where: {
              projectId_userId: {
                projectId: subtask.parentTaskId,
                userId: proposal.proposedBy,
              },
            },
            create: {
              projectId: subtask.parentTaskId,
              userId: proposal.proposedBy,
              addedBy: dto.reviewedBy!,
            },
            update: {},
          });
        }

        await tx.subtaskMember.upsert({
          where: {
            subtaskId_userId: {
              subtaskId: subtask.id,
              userId: proposal.proposedBy,
            },
          },
          create: {
            subtaskId: subtask.id,
            userId: proposal.proposedBy,
            addedBy: dto.reviewedBy!,
          },
          update: {},
        });

        return tx.task.create({
          data: {
            title: proposal.title,
            description: proposal.description,
            context: 'group',
            taskType: 'individual',
            ownerId: dto.reviewedBy!,
            groupId: proposal.groupId,
            parentTaskId: subtask.id,
            assignedTo: proposal.proposedBy,
            requiresEvidence: subtask.requiresEvidence ?? false,
            startDate: proposal.startDate ?? null,
            dueDate: proposal.dueDate ?? null,
            executionStatus: 'todo',
            createdBy: proposal.proposedBy,
          },
        });
      });

      notifyLink = this.buildDeepLink(proposal.groupId, {
        projectId: subtask.parentTaskId,
        subtaskId: subtask.id,
        taskId: resultTask.id,
      });
    }

    const updated = await this.prisma.taskProposal.update({
      where: { id: proposalId },
      data: {
        status: 'approved',
        reviewedBy: dto.reviewedBy,
        reviewedAt: new Date(),
        feedback: dto.feedback?.trim() || null,
        resultTaskId: resultTask?.id,
      },
      include: { resultTask: true },
    });

    await this.sendNotification({
      userId: proposal.proposedBy,
      triggerType: 'TASK_PROPOSAL_APPROVED',
      title: 'Đề xuất công việc được phê duyệt',
      message: `Đề xuất "${proposal.title}" của bạn đã được duyệt và đưa vào bảng công việc.`,
      entityType: 'task',
      entityId: resultTask?.id,
      actorId: dto.reviewedBy,
      link: notifyLink,
    });

    return updated;
  }
}
