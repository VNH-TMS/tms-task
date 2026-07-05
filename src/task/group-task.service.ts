import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  CreateGroupTaskDto,
  AssignGroupTaskDto,
  UpdateTaskStatusDto,
  ApproveGroupTaskDto,
  ApprovalAction,
} from './dto/index.js';

// Valid state transitions for group tasks
const VALID_TRANSITIONS: Record<string, string[]> = {
  todo: ['processing'],
  processing: ['done', 'todo'],
  done: ['processing'],
};

@Injectable()
export class GroupTaskService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Verify user is leader (owner) of the group
   * Calls tms-group internally via DB (group_id is stored on task)
   * For V1: we trust the x-user-id header and check task ownership
   */
  private async verifyLeader(userId: string, groupId: string): Promise<void> {
    // Check if user has any task with owner role in this group
    // Since we store ownerId on tasks, leader = the one who creates tasks
    // For cross-service: we trust the frontend to validate group membership
    // In production, this would call tms-group API
  }

  /**
   * Leader tạo task cho nhóm
   */
  async createGroupTask(leaderId: string, dto: CreateGroupTaskDto) {
    return this.prisma.task.create({
      data: {
        title: dto.title,
        description: dto.description ?? null,
        context: 'group',
        taskType: 'group',
        ownerId: leaderId,
        groupId: dto.groupId,
        assignedTo: dto.assignedTo ?? null,
        parentTaskId: null,
        createdBy: leaderId,
        executionStatus: 'todo',
        approvalStatus: dto.assignedTo ? 'pending' : null,
        requiresEvidence: dto.requiresEvidence ?? false,
      },
    });
  }

  /**
   * Lấy tất cả tasks trong nhóm
   * Leader và Staff đều thấy tất cả tasks
   */
  async findGroupTasks(userId: string, groupId: string) {
    const tasks = await this.prisma.task.findMany({
      where: {
        groupId,
        context: 'group',
      },
      orderBy: { createdAt: 'desc' },
    });

    return {
      data: tasks,
      meta: {
        total: tasks.length,
        groupId,
      },
    };
  }

  /**
   * Lấy chi tiết 1 group task
   */
  async findOneGroupTask(taskId: string) {
    const task = await this.prisma.task.findUnique({
      where: { id: taskId },
    });

    if (!task) {
      throw new NotFoundException(`Task không tìm thấy (id: ${taskId})`);
    }

    if (task.context !== 'group') {
      throw new BadRequestException('Task này không phải group task');
    }

    return task;
  }

  /**
   * Leader gán task cho staff
   */
  async assignGroupTask(
    leaderId: string,
    taskId: string,
    dto: AssignGroupTaskDto,
  ) {
    const task = await this.findOneGroupTask(taskId);

    if (task.ownerId !== leaderId) {
      throw new ForbiddenException('Chỉ leader mới có quyền gán task');
    }

    return this.prisma.task.update({
      where: { id: taskId },
      data: {
        assignedTo: dto.assignedTo,
        approvalStatus: 'pending',
        updatedBy: leaderId,
      },
    });
  }

  /**
   * Cập nhật title/description (leader only)
   */
  async updateGroupTask(
    leaderId: string,
    taskId: string,
    data: { title?: string; description?: string },
  ) {
    const task = await this.findOneGroupTask(taskId);

    if (task.ownerId !== leaderId) {
      throw new ForbiddenException('Chỉ leader mới có quyền cập nhật task');
    }

    return this.prisma.task.update({
      where: { id: taskId },
      data: {
        ...(data.title !== undefined ? { title: data.title } : {}),
        ...(data.description !== undefined
          ? { description: data.description }
          : {}),
        updatedBy: leaderId,
      },
    });
  }

  /**
   * Staff cập nhật trạng thái task được giao
   * Khi staff mark 'done' → approvalStatus tự chuyển sang 'pending'
   */
  async updateGroupTaskStatus(
    userId: string,
    taskId: string,
    dto: UpdateTaskStatusDto,
  ) {
    const task = await this.findOneGroupTask(taskId);

    // Leader can update any task, staff can only update assigned tasks
    const isLeader = task.ownerId === userId;
    const isAssignee = task.assignedTo === userId;

    if (!isLeader && !isAssignee) {
      throw new ForbiddenException(
        'Bạn không có quyền cập nhật task này. Chỉ leader hoặc người được gán mới có quyền.',
      );
    }

    const currentStatus = task.executionStatus;
    const newStatus = dto.executionStatus;

    if (currentStatus === newStatus) return task;

    // Validate transition
    const allowed = VALID_TRANSITIONS[currentStatus];
    if (!allowed || !allowed.includes(newStatus)) {
      throw new BadRequestException(
        `Không thể chuyển từ "${currentStatus}" sang "${newStatus}". ` +
          `Transitions hợp lệ: [${(allowed ?? []).join(', ')}]`,
      );
    }

    // When staff marks done → auto set approvalStatus to 'pending'
    const updateData: Record<string, unknown> = {
      executionStatus: newStatus,
      updatedBy: userId,
    };

    if (newStatus === 'done' && !isLeader) {
      // When staff marks a task as 'done', it should always go to 'pending' approval
      // and any previous rejection feedback should be cleared.
      updateData.approvalStatus = 'pending';
      updateData.approvalFeedback = null; // Clear previous feedback
    }

    return this.prisma.task.update({
      where: { id: taskId },
      data: updateData,
    });
  }

  /**
   * Leader approve hoặc reject task
   */
  async approveGroupTask(
    leaderId: string,
    taskId: string,
    dto: ApproveGroupTaskDto,
  ) {
    const task = await this.findOneGroupTask(taskId);

    if (task.ownerId !== leaderId) {
      throw new ForbiddenException('Chỉ leader mới có quyền phê duyệt');
    }

    if (task.executionStatus !== 'done') {
      throw new BadRequestException(
        'Chỉ có thể phê duyệt task đã hoàn thành (status: done)',
      );
    }

    if (dto.action === ApprovalAction.REJECT && !dto.feedback) {
      throw new BadRequestException(
        'Phải cung cấp feedback/lý do khi từ chối',
      );
    }

    const isApprove = dto.action === ApprovalAction.APPROVE;

    // Update task
    const updated = await this.prisma.task.update({
      where: { id: taskId },
      data: {
        approvalStatus: isApprove ? 'approved' : 'rejected',
        approvalFeedback: dto.feedback ?? null,
        approvalReviewedBy: leaderId,
        approvalReviewedAt: new Date(),
        // If rejected, revert to processing so staff can rework
        executionStatus: isApprove ? 'done' : 'processing',
        updatedBy: leaderId,
      },
    });

    // Log approval action
    await this.prisma.approvalAuditLog.create({
      data: {
        taskId,
        action: isApprove ? 'approved' : 'rejected',
        previousStatus: 'pending',
        newStatus: isApprove ? 'approved' : 'rejected',
        feedback: dto.feedback ?? null,
        performedBy: leaderId,
      },
    });

    return updated;
  }

  /**
   * Leader xóa group task
   */
  async deleteGroupTask(leaderId: string, taskId: string) {
    const task = await this.findOneGroupTask(taskId);

    if (task.ownerId !== leaderId) {
      throw new ForbiddenException('Chỉ leader mới có quyền xóa task');
    }

    await this.prisma.task.delete({
      where: { id: taskId },
    });

    return { message: `Task đã xóa thành công` };
  }
}
