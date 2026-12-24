import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../prisma/prisma.service.js';
import { GroupAccessService } from './group-access.service.js';
import {
  CreateSubtaskDto,
  CreateIndividualTaskDto,
  UploadEvidenceDto,
} from './dto/index.js';

const SAFE_EVIDENCE_URL_REGEX =
  /^(?:https?:\/\/[^\s"'<>]+|data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]+)$/i;

const NOTIFICATION_SERVICE_URL =
  process.env.NOTIFICATION_SERVICE_URL || 'http://localhost:3040';

/**
 * Service handling 3-tier task hierarchy:
 * Level 1: Group Task (project/goal)
 * Level 2: Subtask (phase/milestone)
 * Level 3: Individual Task (specific work assigned to staff)
 */
@Injectable()
export class HierarchyService {
  private readonly logger = new Logger(HierarchyService.name);
  private readonly sentDeadlineReminders = new Set<string>();
  private isRemindingDeadlines = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly groupAccess: GroupAccessService,
  ) {}

  private buildGroupTaskLink(
    groupId?: string | null,
    opts?: {
      projectId?: string | null;
      subtaskId?: string | null;
      taskId?: string | null;
    },
  ): string {
    if (!groupId) return '/dashboard';
    const params = new URLSearchParams();
    if (opts?.projectId) params.set('projectId', opts.projectId);
    if (opts?.subtaskId) params.set('subtaskId', opts.subtaskId);
    if (opts?.taskId) params.set('taskId', opts.taskId);
    const qs = params.toString();
    return `/dashboard/groups/${groupId}${qs ? `?${qs}` : ''}`;
  }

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
          entityType: payload.entityType || 'task',
          entityId: payload.entityId,
          actorId: payload.actorId,
          link: payload.link || '/dashboard',
        }),
      });
      if (!res.ok) {
        this.logger.warn(`Notification send failed: ${res.status}`);
      }
    } catch (err) {
      this.logger.warn(`Notification service unreachable: ${err}`);
    }
  }

  // ============================================================
  // Audit Helper
  // ============================================================
  private async logAudit(
    taskId: string,
    action: string,
    performedBy: string,
    previousStatus?: string | null,
    newStatus?: string | null,
    feedback?: string | null,
  ) {
    await this.prisma.approvalAuditLog.create({
      data: {
        taskId,
        action,
        previousStatus: previousStatus ?? undefined,
        newStatus: newStatus ?? undefined,
        feedback: feedback ?? undefined,
        performedBy,
      },
    });
  }

  // ============================================================
  // Soft Delete Helper (not deleted filter)
  // ============================================================
  private notDeleted() {
    return { deletedAt: null } as const;
  }

  // ============================================================
  // Group Task (Project) CRUD
  // ============================================================

  /**
   * Find all top-level group tasks (projects) for a given groupId
   * Returns them with their subtask children mapped to 'subtasks'
   */
  async findProjectsByGroupId(groupId: string, userId?: string) {
    if (userId) {
      await this.groupAccess.assertGroupMember(userId, groupId);
    }
    const projects = await this.prisma.task.findMany({
      where: {
        groupId,
        taskType: 'group',
        parentTaskId: null,
        ...this.notDeleted(),
      },
      select: {
        id: true,
        title: true,
        description: true,
        context: true,
        taskType: true,
        ownerId: true,
        groupId: true,
        parentTaskId: true,
        executionStatus: true,
        orderIndex: true,
        startDate: true,
        dueDate: true,
        createdBy: true,
        updatedBy: true,
        createdAt: true,
        updatedAt: true,
        childTasks: {
          where: { ...this.notDeleted() },
          orderBy: { orderIndex: 'asc' },
          select: {
            id: true,
            title: true,
            executionStatus: true,
            orderIndex: true,
            startDate: true,
            dueDate: true,
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    // Map 'childTasks' relation to 'subtasks' for frontend compatibility
    return projects.map((p) => {
      const { childTasks, ...rest } = p;
      return { ...rest, subtasks: childTasks };
    });
  }

  private parseOptionalDate(
    raw: unknown,
    fieldLabel: string,
  ): Date | null | undefined {
    if (raw === undefined) return undefined;
    if (raw === null || raw === '') return null;
    if (raw instanceof Date) {
      if (Number.isNaN(raw.getTime())) {
        throw new BadRequestException(`Định dạng ${fieldLabel} không hợp lệ`);
      }
      return raw;
    }
    if (typeof raw === 'string') {
      const parsed = new Date(raw);
      if (Number.isNaN(parsed.getTime())) {
        throw new BadRequestException(`Định dạng ${fieldLabel} không hợp lệ`);
      }
      return parsed;
    }
    throw new BadRequestException(`Định dạng ${fieldLabel} không hợp lệ`);
  }

  private assertValidDateRange(start?: Date | null, due?: Date | null) {
    if (start && due && due.getTime() < start.getTime()) {
      throw new BadRequestException(
        'Ngày kết thúc (deadline) không được nhỏ hơn ngày bắt đầu',
      );
    }
  }

  /**
   * Create a top-level group task (project) for a given groupId
   */
  async createProject(
    groupId: string,
    title: string,
    userId: string,
    description?: string,
    rawStartDate?: string | null,
    rawDueDate?: string | null,
  ) {
    await this.groupAccess.assertGroupOwner(userId, groupId);
    const startDate = this.parseOptionalDate(rawStartDate, 'ngày bắt đầu') ?? null;
    const dueDate = this.parseOptionalDate(rawDueDate, 'hạn hoàn thành') ?? null;
    this.assertValidDateRange(startDate, dueDate);

    const project = await this.prisma.task.create({
      data: {
        title,
        description: description ?? null,
        context: 'group',
        taskType: 'group',
        ownerId: userId,
        groupId,
        parentTaskId: null,
        startDate,
        dueDate,
        executionStatus: 'todo',
        createdBy: userId,
      },
    });

    await this.logAudit(project.id, 'created', userId, null, 'todo');

    // Return with empty subtasks array for frontend compatibility
    return { ...project, subtasks: [] };
  }

  // ============================================================
  // Subtask (Level 2) CRUD
  // ============================================================

  /**
   * Create a Subtask (Level 2) under a Group Task
   */
  async createSubtask(dto: CreateSubtaskDto, userId: string) {
    // Verify parent group task exists and user is owner
    const groupTask = await this.prisma.task.findUnique({
      where: { id: dto.groupTaskId, ...this.notDeleted() },
    });

    if (!groupTask) {
      throw new NotFoundException('Group task not found');
    }

    if (groupTask.groupId) {
      await this.groupAccess.assertGroupMember(userId, groupTask.groupId);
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
        ...this.notDeleted(),
      },
      orderBy: { orderIndex: 'desc' },
      take: 1,
    });

    const nextOrderIndex =
      dto.orderIndex ?? (existingSubtasks[0]?.orderIndex ?? 0) + 1;

    const startDate = this.parseOptionalDate(dto.startDate, 'ngày bắt đầu') ?? null;
    const dueDate = this.parseOptionalDate(dto.dueDate, 'hạn hoàn thành') ?? null;
    this.assertValidDateRange(startDate, dueDate);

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
        startDate,
        dueDate,
        executionStatus: 'todo',
        createdBy: userId,
      },
      include: {
        parentTask: {
          select: { id: true, title: true },
        },
      },
    });

    // Audit log
    await this.logAudit(subtask.id, 'created', userId, null, 'todo');

    return subtask;
  }

  /**
   * Create an Individual Task (Level 3) under a Subtask
   */
  async createIndividualTask(dto: CreateIndividualTaskDto, userId: string) {
    // Verify parent subtask exists
    const subtask = await this.prisma.task.findUnique({
      where: { id: dto.subtaskId, ...this.notDeleted() },
      include: { parentTask: true },
    });

    if (!subtask) {
      throw new NotFoundException('Subtask not found');
    }

    if (subtask.taskType !== 'subtask') {
      throw new BadRequestException('Parent must be a subtask');
    }

    // Check authorization: Owner OR ProjectMember
    let isAuthorized = subtask.ownerId === userId;

    if (!isAuthorized && subtask.parentTaskId) {
      const isProjectMember = await this.prisma.projectMember.findUnique({
        where: {
          projectId_userId: {
            projectId: subtask.parentTaskId, // The GroupTask / Project ID
            userId,
          },
        },
      });
      if (isProjectMember) isAuthorized = true;
    }

    if (!isAuthorized) {
      throw new ForbiddenException(
        'Only group owner or project members can create individual tasks',
      );
    }

    // Inherit requiresEvidence from subtask if not explicitly set
    const requiresEvidence =
      dto.requiresEvidence ?? subtask.requiresEvidence ?? false;
    const startDate = this.parseOptionalDate(dto.startDate, 'ngày bắt đầu') ?? null;
    const dueDate = this.parseOptionalDate(dto.dueDate, 'hạn hoàn thành') ?? null;
    this.assertValidDateRange(startDate, dueDate);

    const individualTask = await this.prisma.task.create({
      data: {
        title: dto.title,
        description: dto.description,
        context: 'group',
        taskType: 'individual',
        ownerId: userId,
        groupId: subtask.groupId,
        parentTaskId: dto.subtaskId,
        assignedTo: dto.assignedTo ?? null,
        requiresEvidence,
        startDate,
        dueDate,
        executionStatus: 'todo',
        createdBy: userId,
      },
      include: {
        parentTask: {
          select: { id: true, title: true },
        },
      },
    });

    // Audit log
    await this.logAudit(individualTask.id, 'created', userId, null, 'todo');

    // Notify assigned staff
    if (dto.assignedTo) {
      this.sendNotification({
        userId: dto.assignedTo,
        triggerType: 'task_assigned',
        title: 'Bạn được giao công việc mới',
        message: `Bạn vừa được giao công việc: "${dto.title}"`,
        entityId: individualTask.id,
        actorId: userId,
        link: this.buildGroupTaskLink(
          subtask.groupId || subtask.parentTask?.groupId,
          {
            projectId: subtask.parentTaskId,
            subtaskId: subtask.id,
            taskId: individualTask.id,
          },
        ),
      });
    }

    return individualTask;
  }

  /**
   * Get full hierarchy tree for a group task in 2 indexed queries (O(N) assembly).
   * When slim=true, omits multi-MB base64 evidenceUrl blobs from Postgres TOAST while preserving hasEvidence & external links.
   */
  async getGroupTaskTree(groupTaskId: string, userId: string, slim = false) {
    const groupTask = await this.prisma.task.findUnique({
      where: { id: groupTaskId, ...this.notDeleted() },
      select: {
        id: true,
        title: true,
        description: true,
        context: true,
        taskType: true,
        ownerId: true,
        groupId: true,
        parentTaskId: true,
        executionStatus: true,
        orderIndex: true,
        startDate: true,
        dueDate: true,
        createdBy: true,
        updatedBy: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    if (!groupTask) {
      throw new NotFoundException('Group task not found');
    }

    if (groupTask.groupId) {
      await this.groupAccess.assertGroupMember(userId, groupTask.groupId);
    }

    // Get all subtasks (excluding soft-deleted, without reading TOAST evidenceUrl)
    const subtasks = await this.prisma.task.findMany({
      where: {
        parentTaskId: groupTaskId,
        taskType: 'subtask',
        ...this.notDeleted(),
      },
      select: {
        id: true,
        title: true,
        description: true,
        context: true,
        taskType: true,
        ownerId: true,
        groupId: true,
        parentTaskId: true,
        executionStatus: true,
        requiresEvidence: true,
        orderIndex: true,
        startDate: true,
        dueDate: true,
        createdBy: true,
        updatedBy: true,
        createdAt: true,
        updatedAt: true,
      },
      orderBy: [{ orderIndex: 'asc' }, { createdAt: 'asc' }],
    });

    if (subtasks.length === 0) {
      return { ...groupTask, subtasks: [] };
    }

    const subtaskIds = subtasks.map((s) => s.id);

    if (slim) {
      const [rawTasks, evidenceMeta] = await Promise.all([
        this.prisma.task.findMany({
          where: {
            parentTaskId: { in: subtaskIds },
            taskType: 'individual',
            ...this.notDeleted(),
          },
          select: {
            id: true,
            title: true,
            description: true,
            context: true,
            taskType: true,
            ownerId: true,
            groupId: true,
            parentTaskId: true,
            assignedTo: true,
            executionStatus: true,
            approvalStatus: true,
            approvalFeedback: true,
            approvalReviewedBy: true,
            approvalReviewedAt: true,
            requiresEvidence: true,
            importBatchId: true,
            invitationId: true,
            orderIndex: true,
            startDate: true,
            dueDate: true,
            createdBy: true,
            updatedBy: true,
            createdAt: true,
            updatedAt: true,
            unassignedEntries: {
              where: { reassignedTo: null },
              orderBy: { createdAt: 'desc' },
              take: 1,
              select: {
                id: true,
                reason: true,
                previousAssigneeId: true,
                createdAt: true,
              },
            },
          },
          orderBy: { createdAt: 'asc' },
        }),
        this.prisma.$queryRaw<Array<{ id: string; slimUrl: string | null }>>`
          SELECT id,
                 CASE WHEN left(evidence_url, 5) = 'data:' THEN NULL ELSE evidence_url END AS "slimUrl"
          FROM tasks
          WHERE parent_task_id = ANY(${subtaskIds}::uuid[])
            AND task_type = 'individual'
            AND deleted_at IS NULL
            AND evidence_url IS NOT NULL
        `,
      ]);

      const evidenceMap = new Map<string, string | null>();
      for (const row of evidenceMeta) {
        evidenceMap.set(row.id, row.slimUrl);
      }

      const byParent = new Map<string, Array<Record<string, unknown>>>();
      for (const task of rawTasks) {
        const pid = task.parentTaskId;
        if (!pid) continue;
        const hasEvidence = evidenceMap.has(task.id);
        const enriched = {
          ...task,
          hasEvidence,
          evidenceUrl: hasEvidence ? evidenceMap.get(task.id) ?? null : null,
        };
        const bucket = byParent.get(pid);
        if (bucket) bucket.push(enriched);
        else byParent.set(pid, [enriched]);
      }

      return {
        ...groupTask,
        subtasks: subtasks.map((subtask) => ({
          ...subtask,
          individualTasks: byParent.get(subtask.id) ?? [],
        })),
      };
    }

    const individualTasks = await this.prisma.task.findMany({
      where: {
        parentTaskId: { in: subtaskIds },
        taskType: 'individual',
        ...this.notDeleted(),
      },
      include: {
        unassignedEntries: {
          where: { reassignedTo: null },
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: {
            id: true,
            reason: true,
            previousAssigneeId: true,
            createdAt: true,
          },
        },
      },
      orderBy: { createdAt: 'asc' },
    });

    const byParent = new Map<string, Array<Record<string, unknown>>>();
    for (const task of individualTasks) {
      const pid = task.parentTaskId;
      if (!pid) continue;
      const enriched = {
        ...task,
        hasEvidence: Boolean(task.evidenceUrl),
      };
      const bucket = byParent.get(pid);
      if (bucket) bucket.push(enriched);
      else byParent.set(pid, [enriched]);
    }

    return {
      ...groupTask,
      subtasks: subtasks.map((subtask) => ({
        ...subtask,
        individualTasks: byParent.get(subtask.id) ?? [],
      })),
    };
  }

  /**
   * Upload evidence for an individual task
   */
  async uploadEvidence(dto: UploadEvidenceDto, userId: string) {
    const task = await this.prisma.task.findUnique({
      where: { id: dto.taskId, ...this.notDeleted() },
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

    const trimmedUrl = (dto.evidenceUrl || '').trim();
    if (!trimmedUrl || trimmedUrl.length > 10 * 1024 * 1024 || !SAFE_EVIDENCE_URL_REGEX.test(trimmedUrl)) {
      throw new BadRequestException(
        'Invalid evidenceUrl: only http(s) URLs or base64 image data URIs are allowed',
      );
    }

    // Update task with evidence URL
    const updatedTask = await this.prisma.task.update({
      where: { id: dto.taskId },
      data: {
        evidenceUrl: trimmedUrl,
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
        ...this.notDeleted(),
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
    } else if (
      anyProcessing ||
      individualTasks.some((t) => t.executionStatus === 'done')
    ) {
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
  async getSubtasks(groupTaskId: string, userId?: string) {
    const groupTask = await this.prisma.task.findUnique({
      where: { id: groupTaskId, ...this.notDeleted() },
      select: { id: true, groupId: true },
    });
    if (!groupTask) {
      throw new NotFoundException('Group task not found');
    }
    if (userId && groupTask.groupId) {
      await this.groupAccess.assertGroupMember(userId, groupTask.groupId);
    }
    return this.prisma.task.findMany({
      where: {
        parentTaskId: groupTaskId,
        taskType: 'subtask',
        ...this.notDeleted(),
      },
      orderBy: { orderIndex: 'asc' },
    });
  }

  /**
   * Get all individual tasks for a subtask
   */
  async getIndividualTasks(subtaskId: string, userId?: string) {
    const subtask = await this.prisma.task.findUnique({
      where: { id: subtaskId, ...this.notDeleted() },
      select: { id: true, groupId: true, parentTask: { select: { groupId: true } } },
    });
    if (!subtask) {
      throw new NotFoundException('Subtask not found');
    }
    const groupId = subtask.groupId || subtask.parentTask?.groupId;
    if (userId && groupId) {
      await this.groupAccess.assertGroupMember(userId, groupId);
    }
    return this.prisma.task.findMany({
      where: {
        parentTaskId: subtaskId,
        taskType: 'individual',
        ...this.notDeleted(),
      },
      include: {
        unassignedEntries: {
          where: { reassignedTo: null },
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: {
            id: true,
            reason: true,
            previousAssigneeId: true,
            createdAt: true,
          },
        },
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
      where: { id: subtaskId, ...this.notDeleted() },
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
    const member = await this.prisma.subtaskMember.create({
      data: {
        subtaskId,
        userId,
        addedBy,
      },
    });

    // Notify staff
    this.sendNotification({
      userId,
      triggerType: 'subtask_member_added',
      title: 'Được thêm vào hạng mục công việc',
      message: `Bạn đã được thêm vào hạng mục: "${subtask.title}"`,
      entityId: subtaskId,
      actorId: addedBy,
      link: this.buildGroupTaskLink(subtask.groupId, {
        projectId: subtask.parentTaskId,
        subtaskId: subtask.id,
      }),
    });

    return member;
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
      where: { id: subtaskId, ...this.notDeleted() },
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
      where: { id: taskId, ...this.notDeleted() },
      include: { parentTask: true },
    });

    if (!task) {
      throw new NotFoundException('Task not found');
    }

    if (task.taskType !== 'individual') {
      throw new BadRequestException('Only individual tasks can be approved');
    }

    // Check authorization: Owner OR ProjectMember
    let isAuthorized = task.ownerId === reviewerId;

    if (!isAuthorized && task.parentTask?.parentTaskId) {
      const isProjectMember = await this.prisma.projectMember.findUnique({
        where: {
          projectId_userId: {
            projectId: task.parentTask.parentTaskId, // The GroupTask / Project ID
            userId: reviewerId,
          },
        },
      });
      if (isProjectMember) isAuthorized = true;
    }

    if (!isAuthorized) {
      throw new ForbiddenException(
        'Only group owner or project members can approve tasks',
      );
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
    await this.logAudit(
      taskId,
      'approved',
      reviewerId,
      task.approvalStatus || 'pending',
      'approved',
    );

    // Notify assigned staff
    if (task.assignedTo) {
      this.sendNotification({
        userId: task.assignedTo,
        triggerType: 'task_approved',
        title: 'Công việc đã được phê duyệt',
        message: `Công việc "${task.title}" của bạn đã được phê duyệt`,
        entityId: taskId,
        actorId: reviewerId,
        link: this.buildGroupTaskLink(
          task.groupId || task.parentTask?.groupId,
          {
            projectId: task.parentTask?.parentTaskId,
            subtaskId: task.parentTaskId,
            taskId,
          },
        ),
      });
    }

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
      where: { id: taskId, ...this.notDeleted() },
      include: { parentTask: true },
    });

    if (!task) {
      throw new NotFoundException('Task not found');
    }

    if (task.taskType !== 'individual') {
      throw new BadRequestException('Only individual tasks can be rejected');
    }

    // Check authorization: Owner OR ProjectMember
    let isAuthorized = task.ownerId === reviewerId;

    if (!isAuthorized && task.parentTask?.parentTaskId) {
      const isProjectMember = await this.prisma.projectMember.findUnique({
        where: {
          projectId_userId: {
            projectId: task.parentTask.parentTaskId, // The GroupTask / Project ID
            userId: reviewerId,
          },
        },
      });
      if (isProjectMember) isAuthorized = true;
    }

    if (!isAuthorized) {
      throw new ForbiddenException(
        'Only group owner or project members can reject tasks',
      );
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
    await this.logAudit(
      taskId,
      'rejected',
      reviewerId,
      task.approvalStatus || 'pending',
      'rejected',
      feedback,
    );

    // Notify assigned staff
    if (task.assignedTo) {
      this.sendNotification({
        userId: task.assignedTo,
        triggerType: 'task_rejected',
        title: 'Công việc cần chỉnh sửa lại',
        message: `Công việc "${task.title}" bị từ chối. Phản hồi: ${feedback}`,
        entityId: taskId,
        actorId: reviewerId,
        link: this.buildGroupTaskLink(
          task.groupId || task.parentTask?.groupId,
          {
            projectId: task.parentTask?.parentTaskId,
            subtaskId: task.parentTaskId,
            taskId,
          },
        ),
      });
    }

    return updatedTask;
  }

  /**
   * Staff submits individual task for approval
   * If requiresEvidence=true, evidence must be uploaded first
   */
  async submitIndividualTaskForApproval(taskId: string, staffId: string) {
    const task = await this.prisma.task.findUnique({
      where: { id: taskId, ...this.notDeleted() },
      include: {
        parentTask: {
          select: {
            id: true,
            groupId: true,
            ownerId: true,
            parentTaskId: true,
            parentTask: { select: { id: true, groupId: true, ownerId: true } },
          },
        },
      },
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
    await this.logAudit(taskId, 'submitted', staffId, task.approvalStatus, 'pending');

    // Notify owner / group leader
    const recipients = new Set<string>();
    if (task.ownerId) recipients.add(task.ownerId);
    if (task.parentTask?.ownerId) recipients.add(task.parentTask.ownerId);
    if (task.parentTask?.parentTask?.ownerId) {
      recipients.add(task.parentTask.parentTask.ownerId);
    }
    recipients.delete(staffId);
    if (recipients.size === 0 && task.ownerId) {
      recipients.add(task.ownerId);
    }

    const targetGroupId =
      task.groupId ||
      task.parentTask?.groupId ||
      task.parentTask?.parentTask?.groupId;
    const targetProjectId =
      task.parentTask?.parentTaskId || task.parentTask?.parentTask?.id;
    const deepLink = this.buildGroupTaskLink(targetGroupId, {
      projectId: targetProjectId,
      subtaskId: task.parentTaskId,
      taskId,
    });

    for (const recipientId of recipients) {
      this.sendNotification({
        userId: recipientId,
        triggerType: 'task_submitted',
        title: 'Có công việc chờ phê duyệt',
        message: `Công việc "${task.title}" đã hoàn thành và đang chờ bạn phê duyệt`,
        entityId: taskId,
        actorId: staffId,
        link: deepLink,
      });
    }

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
      where: { id: taskId, ...this.notDeleted() },
    });

    if (!task) {
      throw new NotFoundException('Task not found');
    }

    if (task.taskType !== 'individual') {
      throw new BadRequestException(
        'Only individual tasks can be updated this way',
      );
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

    // Valid transitions for individual tasks:
    // todo → processing (start working)
    // processing → todo (move back)
    // rejected → todo (retry after rejection)
    // rejected → processing (retry after rejection)
    const allowedTransitions: Record<string, string[]> = {
      todo: ['processing'],
      processing: ['todo'],
      rejected: ['todo', 'processing'],
    };

    const allowed = allowedTransitions[task.executionStatus];
    if (allowed && allowed.includes(newStatus)) {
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

  // ============================================================
  // Phase 5: Soft Delete & Cascade
  // ============================================================

  /**
   * Soft delete a task and cascade to children
   */
  async softDeleteTask(taskId: string, userId: string) {
    const task = await this.prisma.task.findUnique({
      where: { id: taskId, ...this.notDeleted() },
    });

    if (!task) {
      throw new NotFoundException('Task not found');
    }

    if (task.ownerId !== userId) {
      throw new ForbiddenException('Only the owner can delete tasks');
    }

    const now = new Date();

    // Cascade soft delete to children
    await this.cascadeSoftDelete(taskId, userId, now);

    // Soft delete the task itself
    const deleted = await this.prisma.task.update({
      where: { id: taskId },
      data: { deletedAt: now, deletedBy: userId, updatedBy: userId },
    });

    // Audit
    await this.logAudit(
      taskId,
      'soft_deleted',
      userId,
      task.executionStatus,
      'deleted',
    );

    return deleted;
  }

  /**
   * Recursively soft delete all children of a task
   */
  private async cascadeSoftDelete(
    parentId: string,
    userId: string,
    now: Date,
  ) {
    const children = await this.prisma.task.findMany({
      where: { parentTaskId: parentId, ...this.notDeleted() },
    });

    for (const child of children) {
      // Recurse first
      await this.cascadeSoftDelete(child.id, userId, now);
      // Then soft delete
      await this.prisma.task.update({
        where: { id: child.id },
        data: { deletedAt: now, deletedBy: userId, updatedBy: userId },
      });
      await this.logAudit(
        child.id,
        'soft_deleted_cascade',
        userId,
        child.executionStatus,
        'deleted',
      );
    }
  }

  /**
   * Restore a soft-deleted task and its children
   */
  async restoreTask(taskId: string, userId: string) {
    const task = await this.prisma.task.findUnique({
      where: { id: taskId },
    });

    if (!task) {
      throw new NotFoundException('Task not found');
    }

    if (!task.deletedAt) {
      throw new BadRequestException('Task is not deleted');
    }

    if (task.ownerId !== userId) {
      throw new ForbiddenException('Only the owner can restore tasks');
    }

    // Restore children
    await this.cascadeRestore(taskId, userId);

    // Restore the task itself
    const restored = await this.prisma.task.update({
      where: { id: taskId },
      data: { deletedAt: null, deletedBy: null, updatedBy: userId },
    });

    await this.logAudit(
      taskId,
      'restored',
      userId,
      'deleted',
      restored.executionStatus,
    );

    return restored;
  }

  private async cascadeRestore(parentId: string, userId: string) {
    const children = await this.prisma.task.findMany({
      where: { parentTaskId: parentId, deletedAt: { not: null } },
    });

    for (const child of children) {
      await this.cascadeRestore(child.id, userId);
      await this.prisma.task.update({
        where: { id: child.id },
        data: { deletedAt: null, deletedBy: null, updatedBy: userId },
      });
      await this.logAudit(
        child.id,
        'restored_cascade',
        userId,
        'deleted',
        child.executionStatus,
      );
    }
  }

  /**
   * Cascade complete: when parent is marked done, mark all children done
   */
  async cascadeComplete(taskId: string, userId: string) {
    const task = await this.prisma.task.findUnique({
      where: { id: taskId, ...this.notDeleted() },
    });

    if (!task) {
      throw new NotFoundException('Task not found');
    }

    if (task.ownerId !== userId) {
      throw new ForbiddenException('Only the owner can cascade complete');
    }

    // Mark the task done
    await this.prisma.task.update({
      where: { id: taskId },
      data: { executionStatus: 'done', updatedBy: userId },
    });
    await this.logAudit(
      taskId,
      'cascade_completed',
      userId,
      task.executionStatus,
      'done',
    );

    // Cascade to children
    const rootProjectId =
      task.taskType === 'group' ? task.id : task.parentTaskId;
    await this.cascadeCompleteChildren(taskId, userId, rootProjectId);

    return { message: 'Task and all children marked as done' };
  }

  private async cascadeCompleteChildren(
    parentId: string,
    userId: string,
    projectId?: string | null,
  ) {
    const children = await this.prisma.task.findMany({
      where: { parentTaskId: parentId, ...this.notDeleted() },
    });

    for (const child of children) {
      const prevStatus = child.executionStatus;
      await this.prisma.task.update({
        where: { id: child.id },
        data: {
          executionStatus: 'done',
          updatedBy: userId,
          ...(child.taskType === 'individual' &&
          child.approvalStatus !== 'approved'
            ? {
                approvalStatus: 'approved',
                approvalReviewedBy: userId,
                approvalReviewedAt: new Date(),
              }
            : {}),
        },
      });
      await this.logAudit(
        child.id,
        'cascade_completed',
        userId,
        prevStatus,
        'done',
      );

      // Notify assigned staff
      if (child.assignedTo) {
        this.sendNotification({
          userId: child.assignedTo,
          triggerType: 'task_completed',
          title: 'Công việc đã hoàn tất',
          message: `Công việc "${child.title}" đã được trưởng nhóm đánh dấu hoàn thành`,
          entityId: child.id,
          actorId: userId,
          link: this.buildGroupTaskLink(child.groupId, {
            projectId,
            subtaskId:
              child.taskType === 'individual' ? child.parentTaskId : child.id,
            taskId: child.taskType === 'individual' ? child.id : null,
          }),
        });
      }

      await this.cascadeCompleteChildren(child.id, userId, projectId);
    }
  }

  // ============================================================
  // Project Member CRUD (NEW)
  // ============================================================

  /**
   * Get all members of a project (group task)
   */
  async getProjectMembers(projectId: string, userId: string) {
    const projectTask = await this.prisma.task.findUnique({
      where: { id: projectId, ...this.notDeleted() },
    });
    if (!projectTask) {
      throw new NotFoundException('Project not found');
    }
    if (projectTask.groupId) {
      await this.groupAccess.assertGroupMember(userId, projectTask.groupId);
    }
    return this.prisma.projectMember.findMany({
      where: { projectId },
      orderBy: { createdAt: 'asc' },
    });
  }

  /**
   * Add a member to a project (group task)
   */
  async addProjectMember(
    projectId: string,
    memberUserId: string,
    addedBy: string,
  ) {
    const projectTask = await this.prisma.task.findUnique({
      where: { id: projectId, ...this.notDeleted() },
    });
    if (!projectTask) {
      throw new NotFoundException('Project not found');
    }
    if (projectTask.taskType !== 'group') {
      throw new BadRequestException('Task must be a group task (project)');
    }
    if (projectTask.ownerId !== addedBy) {
      throw new ForbiddenException('Only the project owner can add members');
    }
    if (projectTask.groupId) {
      await this.groupAccess.assertGroupMember(memberUserId, projectTask.groupId);
    }
    const existing = await this.prisma.projectMember.findFirst({
      where: { projectId, userId: memberUserId },
    });
    if (existing) {
      throw new BadRequestException('User is already a project member');
    }
    return this.prisma.projectMember.create({
      data: { projectId, userId: memberUserId, addedBy },
    });
  }

  /**
   * Remove a member from a project
   */
  async removeProjectMember(
    projectId: string,
    memberUserId: string,
    requesterId: string,
  ) {
    const projectTask = await this.prisma.task.findUnique({
      where: { id: projectId, ...this.notDeleted() },
    });
    if (!projectTask) {
      throw new NotFoundException('Project not found');
    }
    if (projectTask.ownerId !== requesterId) {
      throw new ForbiddenException(
        'Only the project owner can remove members',
      );
    }
    const member = await this.prisma.projectMember.findFirst({
      where: { projectId, userId: memberUserId },
    });
    if (!member) {
      throw new NotFoundException('Member not found in this project');
    }
    await this.prisma.projectMember.delete({ where: { id: member.id } });
    return { message: 'Member removed from project successfully' };
  }

  // ============================================================
  // Single-item CRUD for Subtasks and Individual Tasks
  // ============================================================

  async getSubtaskById(subtaskId: string, userId?: string) {
    const subtask = await this.prisma.task.findUnique({
      where: { id: subtaskId, ...this.notDeleted() },
      include: {
        childTasks: { where: { ...this.notDeleted() } },
        parentTask: { select: { groupId: true } },
      },
    });
    if (!subtask || subtask.taskType !== 'subtask') {
      throw new NotFoundException('Subtask not found');
    }
    const groupId = subtask.groupId || subtask.parentTask?.groupId;
    if (userId && groupId) {
      await this.groupAccess.assertGroupMember(userId, groupId);
    }
    const { parentTask: _parentTask, ...rest } = subtask;
    const members = await this.prisma.subtaskMember.findMany({
      where: { subtaskId },
    });
    return { ...rest, subtaskMembers: members };
  }

  async updateSubtask(subtaskId: string, data: Record<string, any>, userId: string) {
    const subtask = await this.prisma.task.findUnique({
      where: { id: subtaskId, ...this.notDeleted() },
      include: { parentTask: true },
    });
    if (!subtask || subtask.taskType !== 'subtask') {
      throw new NotFoundException('Subtask not found');
    }
    if (subtask.parentTask?.ownerId !== userId) {
      throw new ForbiddenException('Only the project owner can update subtasks');
    }
    const { taskType, id, parentTaskId, ownerId, ...safeData } = data;
    if ('startDate' in safeData) {
      safeData.startDate = this.parseOptionalDate(safeData.startDate, 'ngày bắt đầu');
    }
    if ('dueDate' in safeData) {
      safeData.dueDate = this.parseOptionalDate(safeData.dueDate, 'hạn hoàn thành');
    }
    const effectiveSubtaskStart =
      'startDate' in safeData ? safeData.startDate : subtask.startDate;
    const effectiveSubtaskDue =
      'dueDate' in safeData ? safeData.dueDate : subtask.dueDate;
    this.assertValidDateRange(effectiveSubtaskStart, effectiveSubtaskDue);

    return this.prisma.task.update({
      where: { id: subtaskId },
      data: safeData,
    });
  }

  async deleteSubtask(subtaskId: string, userId: string) {
    const subtask = await this.prisma.task.findUnique({
      where: { id: subtaskId, ...this.notDeleted() },
      include: { parentTask: true },
    });
    if (!subtask || subtask.taskType !== 'subtask') {
      throw new NotFoundException('Subtask not found');
    }
    if (subtask.parentTask?.ownerId !== userId) {
      throw new ForbiddenException('Only the project owner can delete subtasks');
    }
    await this.prisma.task.update({
      where: { id: subtaskId },
      data: { deletedAt: new Date() },
    });
    return { message: 'Subtask deleted successfully' };
  }

  async getIndividualTaskById(taskId: string, userId?: string) {
    const task = await this.prisma.task.findUnique({
      where: { id: taskId, ...this.notDeleted() },
      include: {
        parentTask: {
          select: {
            id: true,
            groupId: true,
            parentTaskId: true,
            parentTask: { select: { id: true, groupId: true } },
          },
        },
      },
    });
    if (!task || task.taskType !== 'individual') {
      throw new NotFoundException('Individual task not found');
    }
    const groupId =
      task.groupId ||
      task.parentTask?.groupId ||
      task.parentTask?.parentTask?.groupId ||
      null;
    const projectId =
      task.parentTask?.parentTaskId ||
      task.parentTask?.parentTask?.id ||
      null;
    if (userId && groupId) {
      await this.groupAccess.assertGroupMember(userId, groupId);
    }
    const { parentTask: _parentTask, ...rest } = task;
    return { ...rest, groupId, projectId };
  }

  async updateIndividualTask(taskId: string, data: Record<string, any>, userId: string) {
    const task = await this.prisma.task.findUnique({
      where: { id: taskId, ...this.notDeleted() },
      include: { parentTask: { include: { parentTask: true } } },
    });
    if (!task || task.taskType !== 'individual') {
      throw new NotFoundException('Individual task not found');
    }
    const groupTask = task.parentTask?.parentTask;
    const isOwner = groupTask?.ownerId === userId || task.ownerId === userId;
    if (!isOwner && task.assignedTo !== userId) {
      throw new ForbiddenException('Only the project owner or assignee can update this task');
    }

    const { taskType, id, parentTaskId, ownerId, ...safeData } = data;
    if ('startDate' in safeData) {
      safeData.startDate = this.parseOptionalDate(
        safeData.startDate,
        'ngày bắt đầu (startDate)',
      );
    }
    if ('dueDate' in safeData) {
      safeData.dueDate = this.parseOptionalDate(
        safeData.dueDate,
        'hạn hoàn thành (dueDate)',
      );
    }
    const effectiveStart =
      'startDate' in safeData ? safeData.startDate : task.startDate;
    const effectiveDue =
      'dueDate' in safeData ? safeData.dueDate : task.dueDate;
    this.assertValidDateRange(effectiveStart, effectiveDue);

    const resolvedGroupId =
      task.groupId || task.parentTask?.groupId || groupTask?.groupId || null;

    if ('assignedTo' in safeData && safeData.assignedTo !== task.assignedTo) {
      if (!isOwner) {
        throw new ForbiddenException('Chỉ trưởng nhóm mới có quyền phân công hoặc giao lại công việc');
      }
      if (typeof safeData.assignedTo === 'string' && safeData.assignedTo.trim()) {
        safeData.assignedTo = safeData.assignedTo.trim();
        if (resolvedGroupId) {
          await this.groupAccess.assertGroupMember(safeData.assignedTo, resolvedGroupId);
        }
        // Reset status cleanly when handing over an unassigned / failed / pending / pending-review task to Staff B
        if (
          !task.assignedTo ||
          task.executionStatus === 'pending_assignment' ||
          task.executionStatus === 'assignment_failed'
        ) {
          safeData.executionStatus = 'todo';
          safeData.approvalStatus = null;
          safeData.invitationId = null;
        } else if (
          task.executionStatus === 'done' &&
          task.approvalStatus !== 'approved'
        ) {
          safeData.executionStatus = 'processing';
          safeData.approvalStatus = null;
        }
      } else {
        safeData.assignedTo = null;
        safeData.executionStatus = 'todo';
        safeData.approvalStatus = null;
      }
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const saved = await tx.task.update({
        where: { id: taskId },
        data: { ...safeData, updatedBy: userId },
      });

      if (
        typeof safeData.assignedTo === 'string' &&
        safeData.assignedTo &&
        safeData.assignedTo !== task.assignedTo
      ) {
        if (groupTask?.id) {
          await tx.projectMember.upsert({
            where: {
              projectId_userId: {
                projectId: groupTask.id,
                userId: safeData.assignedTo,
              },
            },
            create: {
              projectId: groupTask.id,
              userId: safeData.assignedTo,
              addedBy: userId,
            },
            update: {},
          });
        }
        if (task.parentTaskId) {
          await tx.subtaskMember.upsert({
            where: {
              subtaskId_userId: {
                subtaskId: task.parentTaskId,
                userId: safeData.assignedTo,
              },
            },
            create: {
              subtaskId: task.parentTaskId,
              userId: safeData.assignedTo,
              addedBy: userId,
            },
            update: {},
          });
        }
        await tx.unassignedTask.updateMany({
          where: { taskId, reassignedTo: null },
          data: {
            reassignedTo: safeData.assignedTo,
            reassignedAt: new Date(),
            reassignedBy: userId,
          },
        });
      } else if (
        'assignedTo' in safeData &&
        safeData.assignedTo === null &&
        task.assignedTo &&
        resolvedGroupId
      ) {
        await tx.unassignedTask.create({
          data: {
            taskId,
            groupId: resolvedGroupId,
            reason: 'staff_removed',
            previousAssigneeId: task.assignedTo,
          },
        });
      }

      return saved;
    });

    if (task.parentTaskId) {
      await this.updateSubtaskStatus(task.parentTaskId).catch(() => undefined);
    }

    if (
      typeof safeData.assignedTo === 'string' &&
      safeData.assignedTo &&
      safeData.assignedTo !== task.assignedTo
    ) {
      this.sendNotification({
        userId: safeData.assignedTo,
        triggerType: 'task_assigned',
        title: 'Bạn được giao công việc mới',
        message: `Bạn vừa được bàn giao công việc: "${updated.title}"`,
        entityId: updated.id,
        actorId: userId,
        link: this.buildGroupTaskLink(resolvedGroupId, {
          projectId: groupTask?.id,
          subtaskId: task.parentTaskId,
          taskId: updated.id,
        }),
      });
    }

    return updated;
  }

  async deleteIndividualTask(taskId: string, userId: string) {
    const task = await this.prisma.task.findUnique({
      where: { id: taskId, ...this.notDeleted() },
      include: { parentTask: { include: { parentTask: true } } },
    });
    if (!task || task.taskType !== 'individual') {
      throw new NotFoundException('Individual task not found');
    }
    const groupTask = task.parentTask?.parentTask;
    if (groupTask?.ownerId !== userId) {
      throw new ForbiddenException('Only the project owner can delete individual tasks');
    }
    await this.prisma.task.update({
      where: { id: taskId },
      data: { deletedAt: new Date() },
    });
    return { message: 'Individual task deleted successfully' };
  }

  /**
   * Project-level statistics & deadline health
   */
  async getProjectStatistics(groupTaskId: string, userId: string) {
    const project = await this.prisma.task.findUnique({
      where: { id: groupTaskId, ...this.notDeleted() },
    });
    if (!project || project.taskType !== 'group') {
      throw new NotFoundException('Project not found');
    }
    if (project.groupId) {
      await this.groupAccess.assertGroupMember(userId, project.groupId);
    }

    const subtasks = await this.prisma.task.findMany({
      where: {
        parentTaskId: groupTaskId,
        taskType: 'subtask',
        ...this.notDeleted(),
      },
      orderBy: [{ orderIndex: 'asc' }, { createdAt: 'asc' }],
    });

    const subtaskIds = subtasks.map((s) => s.id);
    const individualTasks =
      subtaskIds.length > 0
        ? await this.prisma.task.findMany({
            where: {
              parentTaskId: { in: subtaskIds },
              taskType: 'individual',
              ...this.notDeleted(),
            },
          })
        : [];

    const now = new Date();
    const soonThreshold = new Date(now.getTime() + 48 * 60 * 60 * 1000);

    const byStatus = { todo: 0, processing: 0, review: 0, done: 0 };
    let overdueCount = 0;
    let dueSoonCount = 0;
    let unassignedCount = 0;

    const mapDisplayStatus = (t: {
      executionStatus: string;
      approvalStatus: string | null;
    }): 'todo' | 'processing' | 'review' | 'done' => {
      if (t.executionStatus === 'done' && t.approvalStatus === 'approved') {
        return 'done';
      }
      if (t.executionStatus === 'done' && t.approvalStatus === 'pending') {
        return 'review';
      }
      if (t.approvalStatus === 'rejected' || t.executionStatus === 'processing') {
        return 'processing';
      }
      return 'todo';
    };

    const byAssigneeMap = new Map<
      string,
      { userId: string; total: number; done: number; review: number; processing: number; todo: number; overdue: number }
    >();

    for (const t of individualTasks) {
      const ds = mapDisplayStatus(t);
      byStatus[ds] += 1;

      if (!t.assignedTo && t.executionStatus !== 'pending_assignment') {
        unassignedCount += 1;
      }

      const isFinished = ds === 'done';
      if (!isFinished && t.dueDate) {
        if (t.dueDate < now) {
          overdueCount += 1;
        } else if (t.dueDate <= soonThreshold) {
          dueSoonCount += 1;
        }
      }

      if (t.assignedTo) {
        const cur = byAssigneeMap.get(t.assignedTo) ?? {
          userId: t.assignedTo,
          total: 0,
          done: 0,
          review: 0,
          processing: 0,
          todo: 0,
          overdue: 0,
        };
        cur.total += 1;
        cur[ds] += 1;
        if (!isFinished && t.dueDate && t.dueDate < now) {
          cur.overdue += 1;
        }
        byAssigneeMap.set(t.assignedTo, cur);
      }
    }

    const bySubtask = subtasks.map((st) => {
      const children = individualTasks.filter((t) => t.parentTaskId === st.id);
      const done = children.filter((t) => mapDisplayStatus(t) === 'done').length;
      const overdue = children.filter(
        (t) => mapDisplayStatus(t) !== 'done' && t.dueDate && t.dueDate < now,
      ).length;
      return {
        id: st.id,
        title: st.title,
        total: children.length,
        done,
        overdue,
        completionRate:
          children.length > 0 ? Math.round((done / children.length) * 100) : 0,
      };
    });

    const totalTasks = individualTasks.length;
    const completionRate =
      totalTasks > 0 ? Math.round((byStatus.done / totalTasks) * 100) : 0;

    return {
      projectId: project.id,
      projectTitle: project.title,
      totalSubtasks: subtasks.length,
      totalTasks,
      completionRate,
      overdueCount,
      dueSoonCount,
      unassignedCount,
      byStatus,
      bySubtask,
      byAssignee: Array.from(byAssigneeMap.values()).sort(
        (a, b) => b.total - a.total,
      ),
    };
  }

  /**
   * Periodic reminder for unfinished tasks due within the next 24 hours
   */
  @Cron('0 0 */6 * * *')
  async remindUpcomingDeadlines() {
    if (this.isRemindingDeadlines) return;
    this.isRemindingDeadlines = true;
    try {
      const now = new Date();
      const next24h = new Date(now.getTime() + 24 * 60 * 60 * 1000);
      const dateKey = now.toISOString().slice(0, 10);

      if (this.sentDeadlineReminders.size > 2000) {
        this.sentDeadlineReminders.clear();
      }

      const upcoming = await this.prisma.task.findMany({
        where: {
          deletedAt: null,
          dueDate: { gt: now, lte: next24h },
          NOT: {
            AND: [
              { executionStatus: 'done' },
              { OR: [{ approvalStatus: 'approved' }, { context: 'personal' }] },
            ],
          },
        },
        include: {
          parentTask: {
            select: {
              id: true,
              groupId: true,
              parentTaskId: true,
              parentTask: { select: { id: true, groupId: true } },
            },
          },
        },
        take: 100,
      });

      for (const t of upcoming) {
        const recipientId = t.context === 'personal' ? t.ownerId : t.assignedTo;
        if (!recipientId) continue;

        const dedupKey = `${t.id}:${dateKey}`;
        if (this.sentDeadlineReminders.has(dedupKey)) continue;
        this.sentDeadlineReminders.add(dedupKey);

        const dueStr = t.dueDate
          ? t.dueDate.toLocaleDateString('vi-VN')
          : '';
        const groupId =
          t.groupId ||
          t.parentTask?.groupId ||
          t.parentTask?.parentTask?.groupId ||
          null;
        const projectId =
          t.parentTask?.parentTaskId ||
          t.parentTask?.parentTask?.id ||
          null;

        const link =
          t.context === 'group' && groupId
            ? this.buildGroupTaskLink(groupId, {
                projectId,
                subtaskId: t.parentTaskId,
                taskId: t.id,
              })
            : '/dashboard';

        await this.sendNotification({
          userId: recipientId,
          triggerType: 'TASK_DUE_SOON',
          title: 'Sắp đến hạn công việc',
          message: `Công việc "${t.title}" sắp đến hạn hoàn thành (${dueStr}).`,
          entityType: 'task',
          entityId: t.id,
          link,
        });
      }
    } catch (err) {
      this.logger.warn(`Deadline reminder cron error: ${err}`);
    } finally {
      this.isRemindingDeadlines = false;
    }
  }

  // ============================================================
  // Admin Portal Overview & Audit Logs
  // ============================================================

  async getAdminPlatformOverview() {
    const now = new Date();
    const [allTasks, pendingProposalsCount] = await Promise.all([
      this.prisma.task.findMany({
        where: { deletedAt: null },
        select: {
          id: true,
          context: true,
          taskType: true,
          groupId: true,
          assignedTo: true,
          executionStatus: true,
          approvalStatus: true,
          dueDate: true,
        },
      }),
      this.prisma.taskProposal.count({
        where: { status: 'pending' },
      }),
    ]);

    let totalProjects = 0;
    let totalSubtasks = 0;
    let totalIndividualTasks = 0;
    let totalPersonalTasks = 0;
    let todoTasks = 0;
    let processingTasks = 0;
    let pendingApprovalTasks = 0;
    let completedTasks = 0;
    let overdueTasks = 0;
    let unassignedPoolCount = 0;

    const groupStats: Record<
      string,
      { projects: number; subtasks: number; tasks: number; completed: number; overdue: number; unassigned: number }
    > = {};

    const ensureGroup = (gid: string) => {
      if (!groupStats[gid]) {
        groupStats[gid] = {
          projects: 0,
          subtasks: 0,
          tasks: 0,
          completed: 0,
          overdue: 0,
          unassigned: 0,
        };
      }
      return groupStats[gid];
    };

    for (const t of allTasks) {
      if (t.context === 'personal') {
        totalPersonalTasks += 1;
        if (t.executionStatus === 'done') completedTasks += 1;
        else if (t.executionStatus === 'processing') processingTasks += 1;
        else todoTasks += 1;
        if (t.executionStatus !== 'done' && t.dueDate && t.dueDate < now) {
          overdueTasks += 1;
        }
        continue;
      }

      if (t.taskType === 'group') {
        totalProjects += 1;
        if (t.groupId) ensureGroup(t.groupId).projects += 1;
      } else if (t.taskType === 'subtask') {
        totalSubtasks += 1;
        if (t.groupId) ensureGroup(t.groupId).subtasks += 1;
      } else if (t.taskType === 'individual') {
        totalIndividualTasks += 1;
        const g = t.groupId ? ensureGroup(t.groupId) : null;
        if (g) g.tasks += 1;

        const isDone =
          t.executionStatus === 'done' && t.approvalStatus === 'approved';
        const isReview =
          t.executionStatus === 'done' && t.approvalStatus === 'pending';
        const isProcessing =
          t.executionStatus === 'processing' || t.approvalStatus === 'rejected';

        if (isDone) {
          completedTasks += 1;
          if (g) g.completed += 1;
        } else if (isReview) {
          pendingApprovalTasks += 1;
        } else if (isProcessing) {
          processingTasks += 1;
        } else {
          todoTasks += 1;
        }

        if (!isDone && t.dueDate && t.dueDate < now) {
          overdueTasks += 1;
          if (g) g.overdue += 1;
        }

        if (!t.assignedTo && t.executionStatus !== 'pending_assignment') {
          unassignedPoolCount += 1;
          if (g) g.unassigned += 1;
        }
      }
    }

    return {
      counts: {
        totalProjects,
        totalSubtasks,
        totalIndividualTasks,
        totalPersonalTasks,
        totalWorkItems: totalIndividualTasks + totalPersonalTasks,
        todoTasks,
        processingTasks,
        pendingApprovalTasks,
        completedTasks,
        overdueTasks,
        unassignedPoolCount,
        pendingProposalsCount,
      },
      groupStats,
    };
  }

  async recordAdminAuditLog(payload: {
    actorId: string;
    actorUsername: string;
    action: string;
    targetType: string;
    targetId?: string | null;
    targetLabel?: string | null;
    details?: string | null;
  }) {
    if (!payload.actorId || !payload.action || !payload.targetType) {
      throw new BadRequestException('Thiếu thông tin bắt buộc cho nhật ký kiểm toán');
    }
    return this.prisma.adminAuditLog.create({
      data: {
        actorId: payload.actorId,
        actorUsername: payload.actorUsername || 'admin',
        action: payload.action,
        targetType: payload.targetType,
        targetId: payload.targetId ?? null,
        targetLabel: payload.targetLabel ?? null,
        details: payload.details ?? null,
      },
    });
  }

  async getAdminAuditFeed(limit = 80) {
    const [adminLogs, workflowLogs] = await Promise.all([
      this.prisma.adminAuditLog.findMany({
        orderBy: { createdAt: 'desc' },
        take: limit,
      }),
      this.prisma.approvalAuditLog.findMany({
        orderBy: { performedAt: 'desc' },
        take: limit,
        include: {
          task: {
            select: {
              id: true,
              title: true,
              taskType: true,
              groupId: true,
            },
          },
        },
      }),
    ]);

    return {
      adminLogs,
      workflowLogs: workflowLogs.map((w) => ({
        id: w.id,
        action: w.action,
        previousStatus: w.previousStatus,
        newStatus: w.newStatus,
        feedback: w.feedback,
        performedBy: w.performedBy,
        performedAt: w.performedAt,
        taskId: w.taskId,
        taskTitle: w.task?.title || 'Công việc',
        taskType: w.task?.taskType || 'individual',
        groupId: w.task?.groupId || null,
      })),
    };
  }
}
