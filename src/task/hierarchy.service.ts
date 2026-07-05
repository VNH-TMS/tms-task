import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  CreateSubtaskDto,
  CreateIndividualTaskDto,
  UploadEvidenceDto,
} from './dto/index.js';

/**
 * Service handling 3-tier task hierarchy:
 * Level 1: Group Task (project/goal)
 * Level 2: Subtask (phase/milestone)
 * Level 3: Individual Task (specific work assigned to staff)
 */
@Injectable()
export class HierarchyService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Create a Subtask (Level 2) under a Group Task
   */
  async createSubtask(dto: CreateSubtaskDto, userId: string) {
    // Verify parent group task exists and user is owner
    const groupTask = await this.prisma.task.findUnique({
      where: { id: dto.groupTaskId },
    });

    if (!groupTask) {
      throw new NotFoundException('Group task not found');
    }

    if (groupTask.ownerId !== userId) {
      throw new ForbiddenException('Only group owner can create subtasks');
    }

    if (groupTask.taskType !== 'group') {
      throw new BadRequestException('Parent must be a group task');
    }

    // Get next order index
    const existingSubtasks = await this.prisma.task.findMany({
      where: {
        parentTaskId: dto.groupTaskId,
        taskType: 'subtask',
      },
      orderBy: { orderIndex: 'desc' },
      take: 1,
    });

    const nextOrderIndex =
      dto.orderIndex ?? (existingSubtasks[0]?.orderIndex ?? 0) + 1;

    // Create subtask
    const subtask = await this.prisma.task.create({
      data: {
        title: dto.title,
        description: dto.description,
        context: 'group',
        taskType: 'subtask',
        ownerId: userId,
        groupId: groupTask.groupId,
        parentTaskId: dto.groupTaskId,
        requiresEvidence: dto.requiresEvidence ?? false,
        orderIndex: nextOrderIndex,
        executionStatus: 'todo',
        createdBy: userId,
      },
      include: {
        parentTask: {
          select: { id: true, title: true },
        },
      },
    });

    return subtask;
  }

  /**
   * Create an Individual Task (Level 3) under a Subtask
   */
  async createIndividualTask(dto: CreateIndividualTaskDto, userId: string) {
    // Verify parent subtask exists
    const subtask = await this.prisma.task.findUnique({
      where: { id: dto.subtaskId },
      include: { parentTask: true },
    });

    if (!subtask) {
      throw new NotFoundException('Subtask not found');
    }

    if (subtask.taskType !== 'subtask') {
      throw new BadRequestException('Parent must be a subtask');
    }

    if (subtask.ownerId !== userId) {
      throw new ForbiddenException('Only group owner can create individual tasks');
    }

    // Verify assignee is in the group (call group service via HTTP or assume validation)
    // For now, trust that frontend already validated this

    // Inherit requiresEvidence from subtask if not explicitly set
    const requiresEvidence =
      dto.requiresEvidence ?? subtask.requiresEvidence ?? false;

    const individualTask = await this.prisma.task.create({
      data: {
        title: dto.title,
        description: dto.description,
        context: 'group',
        taskType: 'individual',
        ownerId: userId,
        groupId: subtask.groupId,
        parentTaskId: dto.subtaskId,
        assignedTo: dto.assignedTo,
        requiresEvidence,
        executionStatus: 'todo',
        createdBy: userId,
      },
      include: {
        parentTask: {
          select: { id: true, title: true },
        },
      },
    });

    return individualTask;
  }

  /**
   * Get full hierarchy tree for a group task
   */
  async getGroupTaskTree(groupTaskId: string, userId: string) {
    const groupTask = await this.prisma.task.findUnique({
      where: { id: groupTaskId },
    });

    if (!groupTask) {
      throw new NotFoundException('Group task not found');
    }

    // Get all subtasks
    const subtasks = await this.prisma.task.findMany({
      where: {
        parentTaskId: groupTaskId,
        taskType: 'subtask',
      },
      orderBy: { orderIndex: 'asc' },
    });

    // Get all individual tasks for these subtasks
    const subtaskIds = subtasks.map((s) => s.id);
    const individualTasks = await this.prisma.task.findMany({
      where: {
        parentTaskId: { in: subtaskIds },
        taskType: 'individual',
      },
      orderBy: { createdAt: 'asc' },
    });

    // Build tree structure
    const tree = {
      ...groupTask,
      subtasks: subtasks.map((subtask) => ({
        ...subtask,
        individualTasks: individualTasks.filter(
          (task) => task.parentTaskId === subtask.id,
        ),
      })),
    };

    return tree;
  }

  /**
   * Upload evidence for an individual task
   */
  async uploadEvidence(dto: UploadEvidenceDto, userId: string) {
    const task = await this.prisma.task.findUnique({
      where: { id: dto.taskId },
    });

    if (!task) {
      throw new NotFoundException('Task not found');
    }

    // Only assigned staff can upload evidence
    if (task.assignedTo !== userId) {
      throw new ForbiddenException('Only assigned staff can upload evidence');
    }

    if (!task.requiresEvidence) {
      throw new BadRequestException('This task does not require evidence');
    }

    // Update task with evidence URL
    const updatedTask = await this.prisma.task.update({
      where: { id: dto.taskId },
      data: {
        evidenceUrl: dto.evidenceUrl,
        updatedBy: userId,
      },
    });

    return updatedTask;
  }

  /**
   * Update subtask execution status based on its individual tasks
   */
  async updateSubtaskStatus(subtaskId: string) {
    const individualTasks = await this.prisma.task.findMany({
      where: {
        parentTaskId: subtaskId,
        taskType: 'individual',
      },
    });

    if (individualTasks.length === 0) {
      // No individual tasks yet, keep subtask as todo
      return;
    }

    const allDone = individualTasks.every(
      (task) =>
        task.executionStatus === 'done' && task.approvalStatus === 'approved',
    );
    const anyProcessing = individualTasks.some(
      (task) => task.executionStatus === 'processing',
    );

    let newStatus = 'todo';
    if (allDone) {
      newStatus = 'done';
    } else if (anyProcessing || individualTasks.some((t) => t.executionStatus === 'done')) {
      newStatus = 'processing';
    }

    await this.prisma.task.update({
      where: { id: subtaskId },
      data: { executionStatus: newStatus },
    });
  }

  /**
   * Get all subtasks for a group task
   */
  async getSubtasks(groupTaskId: string) {
    return this.prisma.task.findMany({
      where: {
        parentTaskId: groupTaskId,
        taskType: 'subtask',
      },
      orderBy: { orderIndex: 'asc' },
    });
  }

  /**
   * Get all individual tasks for a subtask
   */
  async getIndividualTasks(subtaskId: string) {
    return this.prisma.task.findMany({
      where: {
        parentTaskId: subtaskId,
        taskType: 'individual',
      },
      orderBy: { createdAt: 'asc' },
    });
  }

  /**
   * Add staff member to a subtask (Level 2)
   * Staff must be added before individual tasks can be created for them
   */
  async addStaffToSubtask(
    subtaskId: string,
    userId: string,
    addedBy: string,
  ) {
    // Verify subtask exists and user is owner
    const subtask = await this.prisma.task.findUnique({
      where: { id: subtaskId },
    });

    if (!subtask) {
      throw new NotFoundException('Subtask not found');
    }

    if (subtask.taskType !== 'subtask') {
      throw new BadRequestException('Task must be a subtask');
    }

    if (subtask.ownerId !== addedBy) {
      throw new ForbiddenException('Only group owner can add staff to subtask');
    }

    // Check if already added
    const existing = await this.prisma.subtaskMember.findUnique({
      where: {
        subtaskId_userId: {
          subtaskId,
          userId,
        },
      },
    });

    if (existing) {
      throw new BadRequestException('Staff already added to this subtask');
    }

    // Add staff member
    return this.prisma.subtaskMember.create({
      data: {
        subtaskId,
        userId,
        addedBy,
      },
    });
  }

  /**
   * Remove staff member from a subtask
   */
  async removeStaffFromSubtask(
    subtaskId: string,
    userId: string,
    removedBy: string,
  ) {
    const subtask = await this.prisma.task.findUnique({
      where: { id: subtaskId },
    });

    if (!subtask) {
      throw new NotFoundException('Subtask not found');
    }

    if (subtask.ownerId !== removedBy) {
      throw new ForbiddenException(
        'Only group owner can remove staff from subtask',
      );
    }

    const member = await this.prisma.subtaskMember.findUnique({
      where: {
        subtaskId_userId: {
          subtaskId,
          userId,
        },
      },
    });

    if (!member) {
      throw new NotFoundException('Staff not found in this subtask');
    }

    // Delete the member
    await this.prisma.subtaskMember.delete({
      where: {
        id: member.id,
      },
    });

    return { message: 'Staff removed from subtask successfully' };
  }

  /**
   * Get all staff members for a subtask
   */
  async getSubtaskMembers(subtaskId: string) {
    return this.prisma.subtaskMember.findMany({
      where: { subtaskId },
      orderBy: { createdAt: 'asc' },
    });
  }

  /**
   * Approve an individual task (Level 3)
   * Only group owner can approve
   */
  async approveIndividualTask(taskId: string, reviewerId: string) {
    const task = await this.prisma.task.findUnique({
      where: { id: taskId },
      include: { parentTask: true },
    });

    if (!task) {
      throw new NotFoundException('Task not found');
    }

    if (task.taskType !== 'individual') {
      throw new BadRequestException('Only individual tasks can be approved');
    }

    if (task.ownerId !== reviewerId) {
      throw new ForbiddenException('Only group owner can approve tasks');
    }

    if (task.approvalStatus === 'approved') {
      throw new BadRequestException('Task is already approved');
    }

    // If task requires evidence but doesn't have it, cannot approve
    if (task.requiresEvidence && !task.evidenceUrl) {
      throw new BadRequestException(
        'Cannot approve task without required evidence',
      );
    }

    // Update task
    const updatedTask = await this.prisma.task.update({
      where: { id: taskId },
      data: {
        approvalStatus: 'approved',
        approvalReviewedBy: reviewerId,
        approvalReviewedAt: new Date(),
        approvalFeedback: null, // Clear previous feedback
        executionStatus: 'done',
        updatedBy: reviewerId,
      },
    });

    // Log approval action
    await this.prisma.approvalAuditLog.create({
      data: {
        taskId,
        action: 'approved',
        previousStatus: task.approvalStatus || 'pending',
        newStatus: 'approved',
        performedBy: reviewerId,
      },
    });

    // Update parent subtask status
    if (task.parentTaskId) {
      await this.updateSubtaskStatus(task.parentTaskId);
    }

    return updatedTask;
  }

  /**
   * Reject an individual task (Level 3)
   * Feedback is required when rejecting
   */
  async rejectIndividualTask(
    taskId: string,
    reviewerId: string,
    feedback: string,
  ) {
    if (!feedback || feedback.trim().length === 0) {
      throw new BadRequestException('Feedback is required when rejecting task');
    }

    const task = await this.prisma.task.findUnique({
      where: { id: taskId },
    });

    if (!task) {
      throw new NotFoundException('Task not found');
    }

    if (task.taskType !== 'individual') {
      throw new BadRequestException('Only individual tasks can be rejected');
    }

    if (task.ownerId !== reviewerId) {
      throw new ForbiddenException('Only group owner can reject tasks');
    }

    // Update task
    const updatedTask = await this.prisma.task.update({
      where: { id: taskId },
      data: {
        approvalStatus: 'rejected',
        approvalFeedback: feedback,
        approvalReviewedBy: reviewerId,
        approvalReviewedAt: new Date(),
        executionStatus: 'processing', // Back to processing for rework
        updatedBy: reviewerId,
      },
    });

    // Log rejection action
    await this.prisma.approvalAuditLog.create({
      data: {
        taskId,
        action: 'rejected',
        previousStatus: task.approvalStatus || 'pending',
        newStatus: 'rejected',
        feedback,
        performedBy: reviewerId,
      },
    });

    return updatedTask;
  }

  /**
   * Staff submits individual task for approval
   * If requiresEvidence=true, evidence must be uploaded first
   */
  async submitIndividualTaskForApproval(taskId: string, staffId: string) {
    const task = await this.prisma.task.findUnique({
      where: { id: taskId },
    });

    if (!task) {
      throw new NotFoundException('Task not found');
    }

    if (task.taskType !== 'individual') {
      throw new BadRequestException('Only individual tasks can be submitted');
    }

    if (task.assignedTo !== staffId) {
      throw new ForbiddenException('Only assigned staff can submit this task');
    }

    if (task.approvalStatus === 'approved') {
      throw new BadRequestException('Task is already approved');
    }

    // Validate evidence requirement
    if (task.requiresEvidence && !task.evidenceUrl) {
      throw new BadRequestException(
        'Cannot submit task for approval without required evidence. Please upload evidence first.',
      );
    }

    // Update task status
    const updatedTask = await this.prisma.task.update({
      where: { id: taskId },
      data: {
        executionStatus: 'done',
        approvalStatus: 'pending',
        approvalFeedback: null, // Clear previous feedback if resubmitting
        updatedBy: staffId,
      },
    });

    // Log submission
    await this.prisma.approvalAuditLog.create({
      data: {
        taskId,
        action: 'submitted',
        previousStatus: task.approvalStatus || null,
        newStatus: 'pending',
        performedBy: staffId,
      },
    });

    return updatedTask;
  }

  /**
   * Update individual task execution status (staff only)
   * Cannot set to 'done' directly - must use submitIndividualTaskForApproval
   */
  async updateIndividualTaskStatus(
    taskId: string,
    userId: string,
    newStatus: string,
  ) {
    const task = await this.prisma.task.findUnique({
      where: { id: taskId },
    });

    if (!task) {
      throw new NotFoundException('Task not found');
    }

    if (task.taskType !== 'individual') {
      throw new BadRequestException('Only individual tasks can be updated this way');
    }

    if (task.assignedTo !== userId) {
      throw new ForbiddenException('Only assigned staff can update this task');
    }

    // Cannot directly set to 'done' - must submit for approval
    if (newStatus === 'done') {
      throw new BadRequestException(
        'Cannot set status to done directly. Use submit for approval instead.',
      );
    }

    // Valid transitions for individual tasks: todo → processing
    if (task.executionStatus === 'todo' && newStatus === 'processing') {
      return this.prisma.task.update({
        where: { id: taskId },
        data: {
          executionStatus: newStatus,
          updatedBy: userId,
        },
      });
    }

    throw new BadRequestException(
      `Invalid status transition from ${task.executionStatus} to ${newStatus}`,
    );
  }
}
