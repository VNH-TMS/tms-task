import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  CreatePersonalTaskDto,
  UpdatePersonalTaskDto,
  UpdateTaskStatusDto,
  ExecutionStatus,
} from './dto/index.js';

// Valid state transitions for personal tasks
const VALID_TRANSITIONS: Record<string, string[]> = {
  todo: ['processing'],
  processing: ['done', 'todo'],
  done: ['processing'],
};

@Injectable()
export class TaskService {
  constructor(private readonly prisma: PrismaService) {}

  private validateDateRange(start?: Date | null, due?: Date | null) {
    if (start && due && due.getTime() < start.getTime()) {
      throw new BadRequestException('Ngày hạn hoàn thành không được nhỏ hơn ngày bắt đầu');
    }
  }

  /**
   * Create a new personal task
   */
  async createPersonalTask(userId: string, dto: CreatePersonalTaskDto) {
    const startDate = dto.startDate ? new Date(dto.startDate) : null;
    const dueDate = dto.dueDate ? new Date(dto.dueDate) : null;
    this.validateDateRange(startDate, dueDate);

    return this.prisma.task.create({
      data: {
        title: dto.title,
        description: dto.description ?? null,
        startDate,
        dueDate,
        context: 'personal',
        taskType: 'individual',
        ownerId: userId,
        createdBy: userId,
        executionStatus: 'todo',
        // Personal tasks: no group, no parent, no assignment, no approval
        groupId: null,
        parentTaskId: null,
        assignedTo: null,
        approvalStatus: null,
      },
    });
  }

  /**
   * Get all personal tasks for a user
   * Supports filtering by status and sorting
   */
  async findAllPersonalTasks(
    userId: string,
    options?: {
      status?: ExecutionStatus;
      sortBy?: 'createdAt' | 'updatedAt';
      sortOrder?: 'asc' | 'desc';
      page?: number;
      limit?: number;
    },
  ) {
    const {
      status,
      sortBy = 'createdAt',
      sortOrder = 'desc',
      page = 1,
      limit = 50,
    } = options ?? {};

    const where = {
      ownerId: userId,
      context: 'personal' as const,
      ...(status ? { executionStatus: status } : {}),
    };

    const [tasks, total] = await Promise.all([
      this.prisma.task.findMany({
        where,
        orderBy: { [sortBy]: sortOrder },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.task.count({ where }),
    ]);

    return {
      data: tasks,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  /**
   * Get details for a single personal task (validates ownership)
   */
  async findOnePersonalTask(userId: string, taskId: string) {
    const task = await this.prisma.task.findUnique({
      where: { id: taskId },
    });

    if (!task) {
      throw new NotFoundException(`Task không tìm thấy (id: ${taskId})`);
    }

    if (task.context !== 'personal') {
      throw new BadRequestException('Task này không phải personal task');
    }

    if (task.ownerId !== userId) {
      throw new ForbiddenException('Bạn không có quyền xem task này');
    }

    return task;
  }

  /**
   * Update title/description of a personal task
   */
  async updatePersonalTask(
    userId: string,
    taskId: string,
    dto: UpdatePersonalTaskDto,
  ) {
    // Validate ownership
    const existing = await this.findOnePersonalTask(userId, taskId);
    const nextStart =
      dto.startDate !== undefined
        ? dto.startDate
          ? new Date(dto.startDate)
          : null
        : existing.startDate;
    const nextDue =
      dto.dueDate !== undefined
        ? dto.dueDate
          ? new Date(dto.dueDate)
          : null
        : existing.dueDate;
    this.validateDateRange(nextStart, nextDue);

    return this.prisma.task.update({
      where: { id: taskId },
      data: {
        ...(dto.title !== undefined ? { title: dto.title } : {}),
        ...(dto.description !== undefined
          ? { description: dto.description }
          : {}),
        ...(dto.startDate !== undefined ? { startDate: nextStart } : {}),
        ...(dto.dueDate !== undefined ? { dueDate: nextDue } : {}),
        updatedBy: userId,
      },
    });
  }

  /**
   * Transition personal task execution status
   * Rules:
   *   todo → processing ✅
   *   processing → done ✅
   *   done → processing ✅ (reopen)
   *   processing → todo ✅ (reset)
   *   todo → done ❌
   *   done → todo ❌
   */
  async updatePersonalTaskStatus(
    userId: string,
    taskId: string,
    dto: UpdateTaskStatusDto,
  ) {
    const task = await this.findOnePersonalTask(userId, taskId);
    const currentStatus = task.executionStatus;
    const newStatus = dto.executionStatus;

    // Same status → no-op
    if (currentStatus === newStatus) {
      return task;
    }

    // Validate transition
    const allowedTransitions = VALID_TRANSITIONS[currentStatus];
    if (!allowedTransitions || !allowedTransitions.includes(newStatus)) {
      throw new BadRequestException(
        `Không thể chuyển từ "${currentStatus}" sang "${newStatus}". ` +
          `Transitions hợp lệ từ "${currentStatus}": [${(allowedTransitions ?? []).join(', ')}]`,
      );
    }

    return this.prisma.task.update({
      where: { id: taskId },
      data: {
        executionStatus: newStatus,
        updatedBy: userId,
      },
    });
  }

  /**
   * Delete a personal task
   */
  async removePersonalTask(userId: string, taskId: string) {
    // Validate ownership
    await this.findOnePersonalTask(userId, taskId);

    await this.prisma.task.delete({
      where: { id: taskId },
    });

    return { message: `Task đã xóa thành công (id: ${taskId})` };
  }
}
