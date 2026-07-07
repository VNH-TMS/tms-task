import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { CreateProposalDto, ReviewProposalDto } from './dto/index.js';

/**
 * Service handling task proposals:
 * Staff can propose new tasks (subtask or individual) for owner approval.
 * Owner reviews and approves/rejects proposals.
 * Approved proposals automatically create the corresponding task.
 */
@Injectable()
export class ProposalService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Create a new task proposal
   */
  async createProposal(dto: CreateProposalDto) {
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

    return proposal;
  }

  /**
   * Get all proposals for a group
   */
  async getProposalsByGroup(groupId: string, status?: string) {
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
  async getProposalsByUser(userId: string) {
    return this.prisma.taskProposal.findMany({
      where: { proposedBy: userId },
      orderBy: { createdAt: 'desc' },
    });
  }

  /**
   * Get a single proposal by ID
   */
  async getProposalById(proposalId: string) {
    const proposal = await this.prisma.taskProposal.findUnique({
      where: { id: proposalId },
      include: { resultTask: true },
    });

    if (!proposal) {
      throw new NotFoundException('Proposal not found');
    }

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

      return updated;
    }

    throw new BadRequestException('Invalid decision');
  }
}