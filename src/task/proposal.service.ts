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

/**
 * Service handling task proposals:
 * Staff can propose new tasks (subtask or individual) for owner approval.
 * Owner reviews and approves/rejects proposals.
 * Approved proposals automatically create the corresponding task.
 */
@Injectable()
export class ProposalService {
  private readonly logger = new Logger(ProposalService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly groupAccess: GroupAccessService,
  ) {}

  // ============================================================
  // Notification Helper
  // ============================================================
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
    await this.groupAccess.assertGroupMember(dto.proposedBy, dto.groupId);
    const proposal = await this.prisma.taskProposal.create({
      data: {
        groupId: dto.groupId,
        proposedBy: dto.proposedBy,
        title: dto.title,
        description: dto.description,
        proposalType: dto.proposalType,
        status: 'pending',
      },
    });

    // Fetch group to get ownerId for notification
    const group = await this.prisma.task.findFirst({
      where: {
        groupId: dto.groupId,
        taskType: 'group',
        deletedAt: null,
      },
      select: { ownerId: true },
    });

    if (group?.ownerId) {
      // Notify owner about new task proposal
      await this.sendNotification({
        userId: group.ownerId,
        triggerType: 'TASK_PROPOSAL_RECEIVED',
        title: 'Đề xuất task mới',
        message: `Có đề xuất task "${dto.title}" từ thành viên trong nhóm`,
        entityType: 'task_proposal',
        entityId: proposal.id,
        actorId: dto.proposedBy,
        link: `/dashboard/groups/${dto.groupId}`,
      });
    }

    return proposal;
  }

  /**
   * Get all proposals for a group
   */
  async getProposalsByGroup(userId: string, groupId: string, status?: string) {
    await this.groupAccess.assertGroupMember(userId, groupId);
    const where: any = { groupId };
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
  async reviewProposal(
    proposalId: string,
    dto: ReviewProposalDto,
  ) {
    const proposal = await this.prisma.taskProposal.findUnique({
      where: { id: proposalId },
    });

    if (!proposal) {
      throw new NotFoundException('Proposal not found');
    }

    await this.groupAccess.assertGroupOwner(dto.reviewedBy, proposal.groupId);

    if (proposal.status !== 'pending') {
      throw new BadRequestException('Proposal has already been reviewed');
    }

    if (dto.decision === 'rejected') {
      // Reject the proposal
      const updated = await this.prisma.taskProposal.update({
        where: { id: proposalId },
        data: {
          status: 'rejected',
          reviewedBy: dto.reviewedBy,
          reviewedAt: new Date(),
          feedback: dto.feedback,
        },
      });

      // Notify proposer about rejection
      await this.sendNotification({
        userId: proposal.proposedBy,
        triggerType: 'TASK_PROPOSAL_REJECTED',
        title: 'Đề xuất task bị từ chối',
        message: dto.feedback
          ? `Đề xuất "${proposal.title}" đã bị từ chối. Lý do: ${dto.feedback}`
          : `Đề xuất "${proposal.title}" đã bị từ chối`,
        entityType: 'task_proposal',
        entityId: proposalId,
        actorId: dto.reviewedBy,
        link: `/dashboard/groups/${proposal.groupId}`,
      });

      return updated;
    }

    // Approved - create the corresponding task
    if (dto.decision === 'approved') {
      // Find a group task to attach to
      const groupTask = await this.prisma.task.findFirst({
        where: {
          groupId: proposal.groupId,
          taskType: 'group',
          deletedAt: null,
        },
      });

      if (!groupTask) {
        throw new BadRequestException(
          'No group task found to attach the proposed task to',
        );
      }

      let resultTask: any;

      if (proposal.proposalType === 'subtask') {
        // Create subtask under the group task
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
            executionStatus: 'todo',
            createdBy: proposal.proposedBy,
          },
        });
      } else if (proposal.proposalType === 'individual') {
        // For individual task proposals, we need a parent subtask
        // Find the first available subtask
        const subtask = await this.prisma.task.findFirst({
          where: {
            groupId: proposal.groupId,
            taskType: 'subtask',
            deletedAt: null,
          },
          orderBy: { createdAt: 'asc' },
        });

        if (!subtask) {
          throw new BadRequestException(
            'No subtask found. Create a subtask first before approving an individual task proposal.',
          );
        }

        resultTask = await this.prisma.task.create({
          data: {
            title: proposal.title,
            description: proposal.description,
            context: 'group',
            taskType: 'individual',
            ownerId: dto.reviewedBy,
            groupId: proposal.groupId,
            parentTaskId: subtask.id,
            assignedTo: proposal.proposedBy,
            requiresEvidence: false,
            executionStatus: 'todo',
            createdBy: proposal.proposedBy,
          },
        });
      }

      // Update proposal with result
      const updated = await this.prisma.taskProposal.update({
        where: { id: proposalId },
        data: {
          status: 'approved',
          reviewedBy: dto.reviewedBy,
          reviewedAt: new Date(),
          feedback: dto.feedback,
          resultTaskId: resultTask?.id,
        },
        include: { resultTask: true },
      });

      // Notify proposer about approval
      await this.sendNotification({
        userId: proposal.proposedBy,
        triggerType: 'TASK_PROPOSAL_APPROVED',
        title: 'Đề xuất task được phê duyệt',
        message: `Đề xuất "${proposal.title}" đã được duyệt và tạo thành task`,
        entityType: 'task',
        entityId: resultTask?.id,
        actorId: dto.reviewedBy,
        link: `/dashboard/groups/${proposal.groupId}`,
      });

      return updated;
    }

    throw new BadRequestException('Invalid decision');
  }
}