import {
  Injectable,
  Logger,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { KeycloakService } from '../keycloak/keycloak.service.js';
import { GroupAccessService } from './group-access.service.js';
import {
  CreateGroupTaskDto,
  AssignGroupTaskDto,
  UpdateTaskStatusDto,
  ApproveGroupTaskDto,
  ApprovalAction,
  BulkImportGroupTaskRowDto,
  ImportRowError,
  BulkImportResultDto,
  StaffInvitationPreview,
  NewProjectInfo,
  ExistingProjectInfo,
} from './dto/index.js';
import { createHash, randomUUID } from 'crypto';
import { Cron, CronExpression } from '@nestjs/schedule';

// Valid state transitions for group tasks
const VALID_TRANSITIONS: Record<string, string[]> = {
  todo: ['processing'],
  processing: ['done', 'todo'],
  done: ['processing'],
  pending_assignment: ['todo', 'assignment_failed'], // NEW: transition when invitation accepted/rejected
  assignment_failed: [], // NEW: terminal state, manual intervention required
};

const GROUP_SERVICE_URL =
  process.env.GROUP_SERVICE_URL || 'http://localhost:3020';

const NOTIFICATION_SERVICE_URL =
  process.env.NOTIFICATION_SERVICE_URL || 'http://localhost:3040';

/** Shape returned by tms-group GET /groups/:id/members */
interface GroupMemberResponse {
  id: string;
  userId: string;
  username: string | null;
  role: 'owner' | 'staff';
  joinedAt: string;
}

@Injectable()
export class GroupTaskService {
  private readonly logger = new Logger(GroupTaskService.name);
  private readonly groupServiceUrl: string;
  private readonly internalSecret: string;
  private isReconciling = false;
  private readonly recentImports = new Map<
    string,
    { expiresAt: number; promise: Promise<BulkImportResultDto> }
  >();

  constructor(
    private readonly prisma: PrismaService,
    private readonly keycloakService: KeycloakService,
    private readonly groupAccess: GroupAccessService,
  ) {
    // Load tms-group service URL from env
    this.groupServiceUrl =
      process.env.GROUP_SERVICE_URL || 'http://localhost:3002';
    this.internalSecret = process.env.INTERNAL_SECRET || '';

    if (!this.internalSecret) {
      this.logger.warn(
        'INTERNAL_SECRET not configured — inter-service calls will fail',
      );
    }
  }

  /**
   * Verify user is leader (owner) of the group
   * Calls tms-group internally via DB (group_id is stored on task)
   * For V1: we trust the x-user-id header and check task ownership
   */
  private async verifyLeader(userId: string, groupId: string): Promise<void> {
    await this.groupAccess.assertGroupOwner(userId, groupId);
  }

  private async sendTaskNotification(payload: {
    userId: string;
    triggerType: string;
    title: string;
    message: string;
    entityId?: string;
    actorId?: string;
    link?: string;
  }): Promise<void> {
    if (!payload.userId) return;
    try {
      const res = await fetch(`${NOTIFICATION_SERVICE_URL}/notifications`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-internal-secret': this.internalSecret,
        },
        body: JSON.stringify({
          userId: payload.userId,
          triggerType: payload.triggerType,
          recipientScope: 'individual',
          title: payload.title,
          message: payload.message,
          entityType: 'task',
          entityId: payload.entityId,
          actorId: payload.actorId,
          link: payload.link || '/dashboard',
        }),
      });
      if (!res.ok) {
        this.logger.warn(`Task notification send failed: ${res.status}`);
      }
    } catch (err) {
      this.logger.warn(`Notification service unreachable: ${err}`);
    }
  }

  /**
   * Leader creates a task for the group
   */
  async createGroupTask(leaderId: string, dto: CreateGroupTaskDto) {
    await this.verifyLeader(leaderId, dto.groupId);
    const created = await this.prisma.task.create({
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

    if (dto.assignedTo) {
      void this.sendTaskNotification({
        userId: dto.assignedTo,
        triggerType: 'task_assigned',
        title: 'Bạn được giao công việc mới',
        message: `Bạn vừa được giao công việc: "${created.title}"`,
        entityId: created.id,
        actorId: leaderId,
        link: created.groupId
          ? `/dashboard/groups/${created.groupId}?projectId=${created.id}`
          : '/dashboard',
      });
    }

    return created;
  }

  /**
   * Get all tasks in a group
   * Both Leader and Staff can view all group tasks
   */
  async findGroupTasks(userId: string, groupId: string) {
    await this.groupAccess.assertGroupMember(userId, groupId);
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
   * Get details for a single group task
   */
  async findOneGroupTask(taskId: string, userId?: string) {
    const task = await this.prisma.task.findUnique({
      where: { id: taskId },
    });

    if (!task) {
      throw new NotFoundException(`Task không tìm thấy (id: ${taskId})`);
    }

    if (task.context !== 'group') {
      throw new BadRequestException('Task này không phải group task');
    }

    if (userId && task.groupId) {
      await this.groupAccess.assertGroupMember(userId, task.groupId);
    }

    return task;
  }

  /**
   * Leader assigns a task to staff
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

    const updated = await this.prisma.$transaction(async (tx) => {
      const saved = await tx.task.update({
        where: { id: taskId },
        data: {
          assignedTo: dto.assignedTo,
          approvalStatus: 'pending',
          updatedBy: leaderId,
        },
      });

      if (dto.assignedTo) {
        await tx.unassignedTask.updateMany({
          where: { taskId, reassignedTo: null },
          data: {
            reassignedTo: dto.assignedTo,
            reassignedAt: new Date(),
            reassignedBy: leaderId,
          },
        });
      }

      return saved;
    });

    if (dto.assignedTo) {
      void this.sendTaskNotification({
        userId: dto.assignedTo,
        triggerType: 'task_assigned',
        title: 'Bạn được giao công việc mới',
        message: `Bạn vừa được giao công việc: "${updated.title}"`,
        entityId: updated.id,
        actorId: leaderId,
        link: updated.groupId
          ? `/dashboard/groups/${updated.groupId}?projectId=${updated.id}`
          : '/dashboard',
      });
    }

    return updated;
  }

  /**
   * Update title/description (leader only)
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
   * Staff updates status of an assigned task
   * When staff marks 'done', approvalStatus automatically transitions to 'pending'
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

    const updated = await this.prisma.task.update({
      where: { id: taskId },
      data: updateData,
    });

    if (newStatus === 'done' && !isLeader && task.ownerId) {
      void this.sendTaskNotification({
        userId: task.ownerId,
        triggerType: 'task_submitted',
        title: 'Có công việc chờ phê duyệt',
        message: `Công việc "${updated.title}" đã hoàn thành và đang chờ bạn phê duyệt`,
        entityId: updated.id,
        actorId: userId,
        link: updated.groupId
          ? `/dashboard/groups/${updated.groupId}?projectId=${updated.id}`
          : '/dashboard',
      });
    }

    return updated;
  }

  /**
   * Leader approves or rejects a task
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

    if (task.assignedTo) {
      void this.sendTaskNotification({
        userId: task.assignedTo,
        triggerType: isApprove ? 'task_approved' : 'task_rejected',
        title: isApprove
          ? 'Công việc đã được phê duyệt'
          : 'Công việc cần chỉnh sửa lại',
        message: isApprove
          ? `Công việc "${task.title}" của bạn đã được phê duyệt`
          : `Công việc "${task.title}" bị từ chối. Phản hồi: ${dto.feedback}`,
        entityId: taskId,
        actorId: leaderId,
        link: task.groupId
          ? `/dashboard/groups/${task.groupId}?projectId=${task.id}`
          : '/dashboard',
      });
    }

    return updated;
  }

  /**
   * Leader deletes a group task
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

  // ============================================================
  // BULK IMPORT — Excel → Group Tasks
  // ============================================================

  /**
   * Get groups where user is owner and build groupId -> groupName map.
   * Returns { ownedGroupIds, groupIdToName } for permission checks + project cache.
   */
  private async buildUserGroupsCache(
    userId: string,
  ): Promise<{
    ownedGroupIds: string[];
    groupIdToName: Map<string, string>;
  }> {
    const url = `${GROUP_SERVICE_URL}/groups`;

    try {
      const res = await fetch(url, {
        headers: {
          'Content-Type': 'application/json',
          'x-user-id': userId,
          ...(this.internalSecret
            ? { 'x-internal-secret': this.internalSecret }
            : {}),
        },
      });

      if (!res.ok) {
        const body = await res.text();
        this.logger.warn(`buildUserGroupsCache: GET /groups failed ${res.status} — ${body}`);
        throw new BadRequestException(
          `Không thể lấy danh sách nhóm của bạn (status ${res.status})`,
        );
      }

      const groups = await res.json();
      if (!Array.isArray(groups)) {
        throw new BadRequestException('Dữ liệu nhóm không hợp lệ');
      }

      // Filter groups where user is owner
      const ownerGroups = groups.filter(g => g.myRole === 'owner');
      const ownedGroupIds = ownerGroups.map(g => g.id);
      const groupIdToName = new Map<string, string>();
      ownerGroups.forEach(g => groupIdToName.set(g.id, g.name));

      this.logger.debug(`[DEBUG] User ${userId} owns ${ownedGroupIds.length} groups`);

      return { ownedGroupIds, groupIdToName };
    } catch (err) {
      if (err instanceof BadRequestException) throw err;
      this.logger.error(`tms-group unreachable: ${err}`);
      throw new BadRequestException(
        'Không thể kết nối tới dịch vụ nhóm (tms-group). Vui lòng thử lại.',
      );
    }
  }

  /**
   * Build a map of projectName -> project info for user-owned groups.
   * Step 1: Get groups where user is owner (via buildUserGroupsCache)
   * Step 2: Query DB to get all projects (taskType='group', parentTaskId=null) in those groups
   * 
   * Returns Map<projectName (lowercase, trimmed), project info>
   * Handles duplicate project names with "GroupName::ProjectName" syntax
   */
  private async buildUserProjectsCache(
    userId: string,
  ): Promise<Map<string, { projectId: string; projectTitle: string; groupId: string; groupName: string; isAmbiguous?: boolean; conflictGroups?: string[] }>> {
    // Step 1: Get groups where user is owner
    const { ownedGroupIds, groupIdToName } = await this.buildUserGroupsCache(userId);

    if (ownedGroupIds.length === 0) {
      this.logger.warn(`[DEBUG] User ${userId} does not own any groups`);
      return new Map();
    }

    // Step 2: Query DB for projects in owned groups
    const projects = await this.prisma.task.findMany({
      where: {
        taskType: 'group',
        parentTaskId: null,
        groupId: { in: ownedGroupIds },
        deletedAt: null,
      },
      select: {
        id: true,
        title: true,
        groupId: true,
      },
    });

    this.logger.debug(`[DEBUG] Found ${projects.length} projects in owned groups`);

    // Build cache and detect duplicates
    const cache = new Map();
    const titleCounter = new Map<string, Array<{ projectId: string; projectTitle: string; groupId: string; groupName: string }>>();

    // First pass: count occurrences
    for (const project of projects) {
      const normalizedTitle = project.title.toLowerCase().trim();
      const groupName = groupIdToName.get(project.groupId!) || project.groupId || 'Unknown';

      if (!titleCounter.has(normalizedTitle)) {
        titleCounter.set(normalizedTitle, []);
      }
      titleCounter.get(normalizedTitle)!.push({
        projectId: project.id,
        projectTitle: project.title,
        groupId: project.groupId!,
        groupName,
      });
    }

    // Second pass: build cache
    for (const [normalizedTitle, entries] of titleCounter.entries()) {
      if (entries.length === 1) {
        cache.set(normalizedTitle, entries[0]);
      } else {
        const conflictGroups = entries.map(e => e.groupName);
        this.logger.warn(`[DEBUG] Ambiguous: "${normalizedTitle}" in ${conflictGroups.join(', ')}`);
        
        cache.set(normalizedTitle, {
          projectId: '',
          projectTitle: normalizedTitle,
          groupId: '',
          groupName: '',
          isAmbiguous: true,
          conflictGroups,
        });

        // Add qualified entries
        for (const entry of entries) {
          const qualifiedKey = `${entry.groupName.toLowerCase().trim()}::${normalizedTitle}`;
          cache.set(qualifiedKey, entry);
        }
      }
    }

    return cache;
  }

  /**
   * Lookup project from cache and verify ownership.
   * Returns { projectId, projectTitle, groupId, groupName } or throws error.
   * 
   * Supports "GroupName::ProjectName" syntax to resolve ambiguous names.
   */
  private lookupAndVerifyProjectOwnership(
    projectNameInput: string,
    cache: Map<string, { projectId: string; projectTitle: string; groupId: string; groupName: string; isAmbiguous?: boolean; conflictGroups?: string[] }>,
  ): { projectId: string; projectTitle: string; groupId: string; groupName: string } {
    const normalizedInput = projectNameInput.toLowerCase().trim();
    
    this.logger.debug(`[DEBUG] lookupAndVerifyProjectOwnership: input="${projectNameInput}"`);
    
    const projectInfo = cache.get(normalizedInput);

    if (!projectInfo) {
      this.logger.warn(`[DEBUG] Lookup failed: "${normalizedInput}" not found`);
      throw new BadRequestException(
        `Không tìm thấy dự án hoặc bạn không có quyền truy cập: "${projectNameInput}"`,
      );
    }

    // Check if ambiguous
    if (projectInfo.isAmbiguous) {
      const groupsList = projectInfo.conflictGroups?.join('", "') || '';
      this.logger.warn(`[DEBUG] Ambiguous: "${projectNameInput}" exists in multiple groups`);
      throw new BadRequestException(
        `Dự án "${projectNameInput}" tồn tại trong nhiều nhóm: "${groupsList}". ` +
        `Vui lòng chỉ định rõ theo cú pháp "TênNhóm::TênDựÁn" (ví dụ: "Marketing::Website Q3").`,
      );
    }

    this.logger.debug(`[DEBUG] Found project: projectId=${projectInfo.projectId}, groupName=${projectInfo.groupName}`);

    return {
      projectId: projectInfo.projectId,
      projectTitle: projectInfo.projectTitle,
      groupId: projectInfo.groupId,
      groupName: projectInfo.groupName,
    };
  }

  /**
   * Create group invitation via tms-group API.
   * Returns invitation ID or null if failed.
   */
  private async createGroupInvitation(
    groupId: string,
    inviteeUserId: string,
    inviterUserId: string,
    inviteeUsername?: string,
  ): Promise<string | null> {
    const url = `${this.groupServiceUrl}/api/v1/groups/${encodeURIComponent(groupId)}/invitations`;
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-user-id': inviterUserId,
          'x-user-name': 'leader',
          ...(this.internalSecret
            ? { 'x-internal-secret': this.internalSecret }
            : {}),
        },
        body: JSON.stringify({
          inviteeId: inviteeUserId,
          inviteeName: inviteeUsername || inviteeUserId,
          message: 'Tự động mời vào nhóm từ Excel import',
        }),
      });

      if (!res.ok) {
        const body = await res.text();
        this.logger.warn(
          `createGroupInvitation failed: ${res.status} — ${body}`,
        );
        return null;
      }

      const data = await res.json();
      return data?.data?.id || data?.id || null;
    } catch (err) {
      this.logger.error(`tms-group unreachable when creating invitation: ${err}`);
      return null;
    }
  }

  /**
   * Fetch group members from tms-group service.
   */
  private async fetchGroupMembers(
    userId: string,
    groupId: string,
  ): Promise<GroupMemberResponse[]> {
    const url = `${GROUP_SERVICE_URL}/groups/${groupId}/members`;
    try {
      const res = await fetch(url, {
        headers: {
          'Content-Type': 'application/json',
          'x-user-id': userId,
          ...(this.internalSecret
            ? { 'x-internal-secret': this.internalSecret }
            : {}),
        },
      });
      if (!res.ok) {
        const body = await res.text();
        this.logger.warn(
          `fetchGroupMembers failed: ${res.status} — ${body}`,
        );
        throw new BadRequestException(
          `Không thể lấy danh sách thành viên nhóm (status ${res.status})`,
        );
      }
      return (await res.json()) as GroupMemberResponse[];
    } catch (err) {
      if (err instanceof BadRequestException) throw err;
      this.logger.error(`tms-group unreachable: ${err}`);
      throw new BadRequestException(
        'Không thể kết nối tới dịch vụ nhóm (tms-group). Vui lòng thử lại.',
      );
    }
  }

  /**
   * Send a single batched notification to an assignee.
   */
  private async sendBulkNotification(payload: {
    userId: string;
    taskCount: number;
    groupId: string;
    actorId: string;
    projectId?: string;
    subtaskId?: string;
    taskId?: string;
  }): Promise<void> {
    if (!payload.userId) return;
    try {
      const params = new URLSearchParams();
      if (payload.projectId) params.set('projectId', payload.projectId);
      if (payload.taskCount === 1 && payload.subtaskId) {
        params.set('subtaskId', payload.subtaskId);
      }
      if (payload.taskCount === 1 && payload.taskId) {
        params.set('taskId', payload.taskId);
      }
      const qs = params.toString();
      const deepLink = `/dashboard/groups/${payload.groupId}${qs ? `?${qs}` : ''}`;

      const res = await fetch(
        `${NOTIFICATION_SERVICE_URL}/notifications`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-internal-secret': this.internalSecret,
          },
          body: JSON.stringify({
            userId: payload.userId,
            triggerType: 'task_assigned',
            recipientScope: 'individual',
            title: 'Bạn được giao công việc mới từ Import Excel',
            message: `Bạn vừa được giao ${payload.taskCount} công việc mới từ file Excel`,
            entityType: 'group',
            entityId: payload.groupId,
            actorId: payload.actorId,
            link: deepLink,
          }),
        },
      );
      if (!res.ok) {
        this.logger.warn(`Bulk notification send failed: ${res.status}`);
      }
    } catch (err) {
      this.logger.warn(`Notification service unreachable: ${err}`);
    }
  }

  /**
   * Send batch notification to leader about failed task assignments.
   * Called by reconcilePendingAssignments when invitations are rejected/expired.
   */
  private async sendAssignmentFailedNotification(payload: {
    userId: string;
    groupId?: string | null;
    failedTasks: Array<{
      taskId: string;
      taskTitle: string;
      staffUsername: string;
      reason: string;
    }>;
  }): Promise<void> {
    if (!payload.userId) return;
    try {
      const reasonVi = (r: string) =>
        r === 'rejected' ? 'đã từ chối lời mời' : r === 'expired' ? 'lời mời hết hạn' : r;
      const taskList = payload.failedTasks
        .map((t) => `"${t.taskTitle}" (${t.staffUsername} - ${reasonVi(t.reason)})`)
        .join(', ');

      const res = await fetch(
        `${NOTIFICATION_SERVICE_URL}/notifications`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-internal-secret': this.internalSecret,
          },
          body: JSON.stringify({
            userId: payload.userId,
            triggerType: 'assignment_failed',
            recipientScope: 'individual',
            title: 'Giao công việc tự động thất bại',
            message: `${payload.failedTasks.length} công việc không thể giao do lời mời bị từ chối hoặc hết hạn: ${taskList}`,
            entityType: 'task',
            entityId: payload.failedTasks[0]?.taskId || null,
            actorId: null,
            link: payload.groupId ? `/dashboard/groups/${payload.groupId}` : '/dashboard',
          }),
        },
      );
      if (!res.ok) {
        this.logger.warn(`Assignment failed notification send failed: ${res.status}`);
      }
    } catch (err) {
      this.logger.warn(`Notification service unreachable: ${err}`);
    }
  }

  /**
   * Parse an Excel file buffer into validated task rows + per-row errors.
   *
   * Expected columns (row 1 = header):
   *  A: Project name (projectName)          — required, lookup project in DB
   *  B: Shared task title (taskChungTitle)   — optional (creates Shared Task/Subtask)
   *  C: Individual task (taskCaNhanTitle)    — optional (creates Individual Task)
   *  D: Staff (staffUsername)                — required when C has a value
   *  E: Evidence flag (requiresEvidence)     — "Có"/"Không" (legacy: "x" or blank)
   * 
   * Validation: flat 7-column rows may specify both B and C; legacy 5-column rows require B or C
   * 
   * ✅ Parser improvements:
   * - (a) Reads from "Dữ liệu" sheet only (guide sheet ignored)
   * - (b) Skips comment rows using fixed prefixes (startsWith, not includes)
   * - (c) Detects placeholder [...] and reports specific error
   * - (d) Uses cell.text instead of String(cell.value) for consistent empty detection
   * - Empty/comment rows don't count toward 100-row limit
   */
  async parseExcelFile(buffer: Buffer): Promise<{
    rows: BulkImportGroupTaskRowDto[];
    errors: ImportRowError[];
  }> {
    const ExcelJS = await import('exceljs').then((m) => m.default ?? m);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
    const sheet = workbook.getWorksheet('Dữ liệu') || workbook.worksheets[0];
    if (!sheet) throw new BadRequestException('File Excel không có sheet nào');
    const headers = Array.from({ length: Math.max(sheet.columnCount, 7) }, (_, i) => String(sheet.getRow(1).getCell(i + 1).text ?? '').trim().toLowerCase());
    const seven =
      Boolean(headers[4]?.includes('ngày bắt đầu') || headers[4]?.includes('start')) ||
      Boolean(headers[5]?.includes('hạn chót') || headers[5]?.includes('due') || headers[5]?.includes('deadline')) ||
      Boolean(headers[6]?.includes('minh chứng') || headers[6]?.includes('evidence'));
    const startCol=seven?5:0, dueCol=seven?6:0, evidenceCol=seven?7:5;
    const rows: BulkImportGroupTaskRowDto[]=[], errors: ImportRowError[]=[]; let count=0;
    const parseDate=(v:unknown,t:string):string|undefined=>{
      if(v==null||!t.trim())return undefined; let y:number,m:number,d:number;
      if(v instanceof Date&&!Number.isNaN(v.getTime())){y=v.getUTCFullYear();m=v.getUTCMonth()+1;d=v.getUTCDate();}
      else {const s=t.trim(),i=s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/),a=s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
        if(i){y=+i[1];m=+i[2];d=+i[3];} else if(a){d=+a[1];m=+a[2];y=+a[3];}
        else if(typeof v==='number'&&Number.isFinite(v)){const x=new Date(Date.UTC(1899,11,30)+v*86400000);y=x.getUTCFullYear();m=x.getUTCMonth()+1;d=x.getUTCDate();}else return undefined;}
      const x=new Date(Date.UTC(y,m-1,d));if(x.getUTCFullYear()!==y||x.getUTCMonth()!==m-1||x.getUTCDate()!==d)return undefined;
      return `${String(y).padStart(4,'0')}-${String(m).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
    };
    sheet.eachRow((row,n)=>{if(n===1)return;const t=(c:number)=>String(row.getCell(c).text??'').trim();
      const projectName=t(1),taskChungTitle=t(2)||undefined,taskCaNhanTitle=t(3)||undefined,staffUsername=t(4)||undefined,st=startCol?t(startCol):'',du=dueCol?t(dueCol):'',ev=t(evidenceCol);
      if(![projectName,taskChungTitle,taskCaNhanTitle,staffUsername,st,du,ev].some(Boolean))return;
      if(projectName.startsWith('⬆')||projectName.startsWith('⚠️'))return;if(++count>100){errors.push({row:n,message:'Vượt quá giới hạn 100 dòng. Các dòng sau bị bỏ qua.'});return;}
      const ph=[projectName,taskChungTitle,taskCaNhanTitle,staffUsername].find(x=>x?.startsWith('[')&&x.endsWith(']'));if(ph){errors.push({row:n,message:`Dòng chứa placeholder mẫu "${ph}".`});return;}
      if(!projectName){errors.push({row:n,message:'Tên dự án (cột A) không được để trống'});return;}if(!taskChungTitle&&!taskCaNhanTitle){errors.push({row:n,message:'Phải điền Task chung (B) hoặc Task cá nhân (C)'});return;}if(taskCaNhanTitle&&!staffUsername){errors.push({row:n,message:'Task cá nhân (cột C) phải có Staff (cột D)'});return;}
      if([projectName,taskChungTitle,taskCaNhanTitle].some(x=>(x?.length??0)>255)){errors.push({row:n,message:'Tên dự án hoặc tiêu đề task không được vượt quá 255 ký tự'});return;}
      const startDate=startCol?parseDate(row.getCell(startCol).value,st):undefined,dueDate=dueCol?parseDate(row.getCell(dueCol).value,du):undefined;
      if((st&&!startDate)||(du&&!dueDate)){errors.push({row:n,message:'Ngày không hợp lệ; dùng YYYY-MM-DD hoặc DD/MM/YYYY'});return;}if(startDate&&dueDate&&dueDate<startDate){errors.push({row:n,message:'Hạn chót phải bằng hoặc sau ngày bắt đầu'});return;}
      const e=ev.toLowerCase();if(e&&!['có','co','yes','x','1','true','không','khong','no','0','false'].includes(e)){errors.push({row:n,message:'Giá trị Cần minh chứng không hợp lệ (Có/Không)'});return;}
      const dto=new BulkImportGroupTaskRowDto();dto.rowIndex=n;dto.projectName=projectName;dto.taskChungTitle=taskChungTitle;dto.taskCaNhanTitle=taskCaNhanTitle;dto.staffUsername=staffUsername;dto.startDate=startDate;dto.dueDate=dueDate;dto.requiresEvidence=['có','co','yes','x','1','true'].includes(e);rows.push(dto);
    });
    if(count===0)throw new BadRequestException('File Excel không có dữ liệu (chỉ có header hoặc trống)');return{rows,errors};
  }
  /**
   * Shared validation + preparation logic for both preview and import.
   * Returns fully validated + enriched data ready for processing.
   * 
   * NEW: Auto-create project support — projects not found in cache are
   * classified as "new" and will be created in currentGroupId.
   * Case-insensitive dedup: keeps first-seen title for new projects.
   */
  private async validateAndPrepareImport(
    userId: string,
    currentGroupId: string,
    fileBuffer: Buffer,
  ): Promise<{
    validRows: Array<{
      row: BulkImportGroupTaskRowDto;
      projectId: string;
      projectTitle: string;
      groupId: string;
      groupName: string;
      staffUserId?: string;
      isMember?: boolean;
      isNewProject: boolean;
    }>;
    errors: ImportRowError[];
    staffNeedingInvitation: Map<
      string,
      {
        username: string;
        userId?: string;
        displayName?: string;
        groupIds: Set<string>;
        taskCount: number;
      }
    >;
    newProjectsMap: Map<string, { projectName: string; firstRow: number }>;
    existingProjectsMap: Map<string, { projectId: string; projectTitle: string; groupId: string; groupName: string }>;
  }> {
    // STEP 1: Build Groups Cache + verify currentGroupId ownership
    const { ownedGroupIds, groupIdToName } = await this.buildUserGroupsCache(userId);

    if (!ownedGroupIds.includes(currentGroupId)) {
      throw new ForbiddenException(
        `Bạn không có quyền owner trong group "${currentGroupId}". Chỉ owner mới được import tasks.`,
      );
    }
    const currentGroupName = groupIdToName.get(currentGroupId) || currentGroupId;

    // STEP 2: Build Projects Cache (existing projects in owned groups)
    const projectsCache = await this.buildUserProjectsCache(userId);

    // STEP 3: Parse Excel File
    const { rows, errors } = await this.parseExcelFile(fileBuffer);

    // STEP 4: Initialize Tracking Variables
    const currentTaskChungId = new Map<string, string>();
    const validRows: Array<{
      row: BulkImportGroupTaskRowDto;
      projectId: string;
      projectTitle: string;
      groupId: string;
      groupName: string;
      staffUserId?: string;
      isMember?: boolean;
      isNewProject: boolean;
    }> = [];
    const previewErrors: ImportRowError[] = [...errors];
    const staffNeedingInvitation = new Map<
      string,
      {
        username: string;
        userId?: string;
        displayName?: string;
        groupIds: Set<string>;
        taskCount: number;
      }
    >();
    const membershipCache = new Map<string, Set<string>>();

    // Track new projects (case-insensitive dedup, keep first-seen title)
    const newProjectsMap = new Map<string, { projectName: string; firstRow: number }>();
    // Track existing projects encountered (dedup by projectId)
    const existingProjectsMap = new Map<string, { projectId: string; projectTitle: string; groupId: string; groupName: string }>();

    // STEP 5: Loop Through Rows Sequentially
    for (const row of rows) {
      try {
        // Sub-step 5.1: Lookup Project — existing or new
        let projectId: string;
        let projectTitle: string;
        let groupId: string;
        let groupName: string;
        let isNewProject = false;

        const normalizedProjectName = row.projectName.toLowerCase().trim();

        // Check ambiguous FIRST — must error, never auto-create
        const cachedEntry = projectsCache.get(normalizedProjectName);
        if (cachedEntry?.isAmbiguous) {
          const groupsList = cachedEntry.conflictGroups?.join('", "') || '';
          previewErrors.push({
            row: row.rowIndex,
            message:
              `Dự án "${row.projectName}" tồn tại trong nhiều nhóm: "${groupsList}". ` +
              `Vui lòng chỉ định rõ theo cú pháp "TênNhóm::TênDựÁn" (ví dụ: "Marketing::Website Q3").`,
          });
          continue;
        }

        // Try to find in existing projects cache (non-ambiguous)
        let projectInfo: ReturnType<typeof this.lookupAndVerifyProjectOwnership> | undefined;
        try {
          projectInfo = this.lookupAndVerifyProjectOwnership(row.projectName, projectsCache);
        } catch (lookupErr) {
          // Only "not found" reaches here (ambiguous already handled above)
          if (lookupErr instanceof BadRequestException) {
            projectInfo = undefined; // Not found → will be new project
          } else {
            throw lookupErr;
          }
        }

        if (projectInfo) {
          // Existing project
          projectId = projectInfo.projectId;
          projectTitle = projectInfo.projectTitle;
          groupId = projectInfo.groupId;
          groupName = projectInfo.groupName;

          if (!existingProjectsMap.has(projectId)) {
            existingProjectsMap.set(projectId, { projectId, projectTitle, groupId, groupName });
          }
        } else {
          // New project — will be created in currentGroupId
          isNewProject = true;
          groupId = currentGroupId;
          groupName = currentGroupName;

          if (newProjectsMap.has(normalizedProjectName)) {
            projectTitle = newProjectsMap.get(normalizedProjectName)!.projectName;
          } else {
            projectTitle = row.projectName.trim();
            newProjectsMap.set(normalizedProjectName, {
              projectName: projectTitle,
              firstRow: row.rowIndex,
            });
          }

          // Stable temp ID per project name (for Task chung tracking)
          projectId = `preview-new-project-${normalizedProjectName}`;
        }

        // Sub-step 5.2: Branch by Task Type
        if (row.taskChungTitle && !row.taskCaNhanTitle) {
          // ===== CASE: LEGACY TASK CHUNG-ONLY ROW (SUBTASK) =====
          const tempTaskId = `preview-subtask-${randomUUID()}`;
          currentTaskChungId.set(projectId, tempTaskId);

          validRows.push({
            row,
            projectId,
            projectTitle,
            groupId,
            groupName,
            isNewProject,
          });
        }
        if (row.taskCaNhanTitle) {
          // Flat rows specify the parent; legacy rows inherit the last parent in this project.
          if (row.taskChungTitle) currentTaskChungId.set(projectId, `preview-subtask-${projectId}:${row.taskChungTitle.toLowerCase()}`);
          const parentTaskChungId = currentTaskChungId.get(projectId);
          if (!parentTaskChungId) {
            previewErrors.push({ row: row.rowIndex, message: `Chưa có Task chung nào phía trên trong dự án "${row.projectName}"` });
            continue;
          }
          // Sub-step 5.2.2: Lookup Staff in Keycloak
          const staffUser = await this.keycloakService.getUserByUsername(
            row.staffUsername!,
          );
          if (!staffUser) {
            previewErrors.push({
              row: row.rowIndex,
              message: `Không tìm thấy user: "${row.staffUsername}"`,
            });
            continue;
          }

          // Sub-step 5.2.3: Check Staff Membership in Group
          if (!membershipCache.has(groupId)) {
            const members = await this.fetchGroupMembers(userId, groupId);
            const memberIds = new Set(members.map((m) => m.userId));
            membershipCache.set(groupId, memberIds);
          }

          const isMember = membershipCache.get(groupId)!.has(staffUser.id);

          if (!isMember) {
            // Staff needs invitation
            const key = row.staffUsername!.toLowerCase();
            if (!staffNeedingInvitation.has(key)) {
              staffNeedingInvitation.set(key, {
                username: staffUser.username,
                userId: staffUser.id,
                displayName: [staffUser.firstName, staffUser.lastName]
                  .filter(Boolean)
                  .join(' ') || undefined,
                groupIds: new Set([groupId]),
                taskCount: 1,
              });
            } else {
              const existing = staffNeedingInvitation.get(key)!;
              existing.groupIds.add(groupId);
              existing.taskCount++;
            }
          }

          validRows.push({
            row,
            projectId,
            projectTitle,
            groupId,
            groupName,
            staffUserId: staffUser.id,
            isMember,
            isNewProject,
          });
        }
      } catch (err) {
        if (
          err instanceof BadRequestException ||
          err instanceof ForbiddenException
        ) {
          previewErrors.push({
            row: row.rowIndex,
            message: err.message,
          });
          continue;
        }
        throw err;
      }
    }

    return {
      validRows,
      errors: previewErrors,
      staffNeedingInvitation,
      newProjectsMap,
      existingProjectsMap,
    };
  }

  /**
   * Preview import — parse Excel and validate WITHOUT inserting.
   * Returns new/existing project classification for UI preview.
   * NO DB writes — new projects get temp IDs like `preview-new-project-*`.
   */
  async previewImportFile(
    userId: string,
    currentGroupId: string,
    fileBuffer: Buffer,
  ): Promise<BulkImportResultDto> {
    // Call shared validation
    const { validRows, errors, staffNeedingInvitation, newProjectsMap, existingProjectsMap } =
      await this.validateAndPrepareImport(userId, currentGroupId, fileBuffer);

    // Parse Excel to get totalRows count
    const { rows, errors: parseErrors } = await this.parseExcelFile(fileBuffer);

    // Convert staffNeedingInvitation Map to StaffInvitationPreview[]
    const staffInvitationPreviews: StaffInvitationPreview[] = Array.from(
      staffNeedingInvitation.values(),
    ).map((s) => ({
      username: s.username,
      taskCount: s.taskCount,
      userId: s.userId,
      displayName: s.displayName,
    }));

    // Convert newProjectsMap to NewProjectInfo[]
    const newProjects: NewProjectInfo[] = Array.from(newProjectsMap.values()).map((p) => ({
      projectName: p.projectName,
      firstRow: p.firstRow,
    }));

    // Convert existingProjectsMap to ExistingProjectInfo[]
    const existingProjects: ExistingProjectInfo[] = Array.from(existingProjectsMap.values()).map((p) => ({
      projectId: p.projectId,
      projectTitle: p.projectTitle,
      groupId: p.groupId,
      groupName: p.groupName,
    }));

    return {
      totalRows: rows.length + parseErrors.length,
      successCount: validRows.length,
      failedCount: errors.length,
      errors: errors,
      validTasks: validRows.map((v) => ({
        row: v.row.rowIndex,
        projectName: v.row.projectName,
        groupId: v.groupId,
        groupName: v.groupName,
        taskChungTitle: v.row.taskChungTitle,
        taskCaNhanTitle: v.row.taskCaNhanTitle,
        staffUsername: v.row.staffUsername,
        requiresEvidence: v.row.requiresEvidence ?? false,
        startDate: v.row.startDate,
        dueDate: v.row.dueDate,
        isMember: v.isMember ?? false,
        isNewProject: v.isNewProject,
      })),
      staffNeedingInvitation: staffInvitationPreviews,
      pendingAssignmentCount: staffNeedingInvitation.size,
      newProjects,
      existingProjects,
    };
  }

  /**
   * Bulk import group tasks from Excel file buffer.
   *
   * Flow (3-TIER + auto-create project):
   *  1. Validate + prepare (shared with preview)
   *  2. Create new projects in currentGroupId (Map dedup by normalized name)
   *  3. Create tasks in DB: Subtask (Shared Task) → Individual Task
   *  4. Create invitations for non-member staff
   *  5. Send batched notifications per (assigneeId, groupId)
   *  6. Return result summary with importBatchId + newProjectsCreated
   * 
   * NOTE: Column B creates Subtask (taskType='subtask', parentTaskId=projectId)
   *       Column C creates Individual Task (taskType='individual', parentTaskId=subtaskId)
   */
  async bulkImportGroupTasks(
    userId: string,
    currentGroupId: string,
    fileBuffer: Buffer,
    allowCrossGroup = false,
  ): Promise<BulkImportResultDto> {
    const now = Date.now();
    for (const [k, entry] of this.recentImports) {
      if (entry.expiresAt <= now) this.recentImports.delete(k);
    }

    const idempotencyKey = createHash('sha256')
      .update(`${userId}:${currentGroupId}:${allowCrossGroup ? '1' : '0'}:`)
      .update(fileBuffer)
      .digest('hex');

    const inflightOrCached = this.recentImports.get(idempotencyKey);
    if (inflightOrCached && inflightOrCached.expiresAt > now) {
      this.logger.log(
        `bulkImport: returning idempotent result for duplicate submission (${idempotencyKey.slice(0, 12)})`,
      );
      return inflightOrCached.promise;
    }

    const promise = this.executeBulkImportGroupTasks(
      userId,
      currentGroupId,
      fileBuffer,
      allowCrossGroup,
    ).catch((err) => {
      this.recentImports.delete(idempotencyKey);
      throw err;
    });

    this.recentImports.set(idempotencyKey, {
      expiresAt: now + 60_000,
      promise,
    });
    return promise;
  }

  private async executeBulkImportGroupTasks(
    userId: string,
    currentGroupId: string,
    fileBuffer: Buffer,
    allowCrossGroup = false,
  ): Promise<BulkImportResultDto> {
    // Call shared validation (independent of preview)
    const { validRows: rawValidRows, errors, newProjectsMap } =
      await this.validateAndPrepareImport(userId, currentGroupId, fileBuffer);

    const validRows = allowCrossGroup
      ? rawValidRows
      : rawValidRows.filter(
          (vr) => vr.isNewProject || vr.groupId === currentGroupId,
        );

    // Parse Excel to get totalRows count
    const { rows, errors: parseErrors } =
      await this.parseExcelFile(fileBuffer);

    this.logger.log(
      `bulkImport: validated ${validRows.length} rows, ${errors.length} errors, ${newProjectsMap.size} new projects to create`,
    );

    // Generate import batch ID (UUID) for tracking
    const importBatchId = randomUUID();

    const createdProjects = new Map<string, string>();
    let newProjectsCreated = 0;
    const newProjectsWithChildren = new Set<string>();
    const createdTaskChung = new Map<string, { taskChungId: string; groupId: string }>();
    const pendingAssignments: Array<{
      taskId: string;
      groupId: string;
      staffUserId: string;
      staffUsername: string;
    }> = [];
    let successCount = 0;
    const importErrors: ImportRowError[] = [...errors];
    const notificationMap = new Map<
      string,
      {
        assigneeId: string;
        groupId: string;
        taskCount: number;
        firstProjectId?: string;
        firstSubtaskId?: string;
        firstTaskId?: string;
      }
    >();

    // ─── STEPS 2–4: Atomic DB Transaction (OPS-01) ───
    // All new Projects, Subtasks (Task chung), and Individual Tasks commit or roll back as one unit.
    if (validRows.length > 0) {
      await this.prisma.$transaction(
        async (tx) => {
          // STEP 2: Create new projects (dedup by normalized name)
          for (const [normalizedName, info] of newProjectsMap) {
            const tempId = `preview-new-project-${normalizedName}`;
            const hasReferencingRows = validRows.some(
              (vr) => vr.projectId === tempId,
            );
            if (!hasReferencingRows) continue;

            const project = await tx.task.create({
              data: {
                title: info.projectName,
                description: null,
                context: 'group',
                taskType: 'group',
                ownerId: userId,
                groupId: currentGroupId,
                assignedTo: null,
                parentTaskId: null,
                createdBy: userId,
                executionStatus: 'todo',
                approvalStatus: null,
                requiresEvidence: false,
                importBatchId: importBatchId,
                invitationId: null,
              },
            });
            createdProjects.set(normalizedName, project.id);
            newProjectsCreated++;
            this.logger.log(
              `Created new project "${info.projectName}" (${project.id}) in group ${currentGroupId}`,
            );
          }

          // STEP 3: Resolve temp projectIds to real IDs
          for (const validRow of validRows) {
            if (validRow.isNewProject) {
              const normalizedName = validRow.row.projectName
                .toLowerCase()
                .trim();
              const realProjectId = createdProjects.get(normalizedName);
              if (realProjectId) {
                (validRow as any).projectId = realProjectId;
              } else {
                (validRow as any)._skipRow = true;
              }
            }
          }

          // Pre-calculate max orderIndex per projectId for Subtasks
          const maxOrderIndexByProject = new Map<string, number>();
          for (const validRow of validRows) {
            if ((validRow as any)._skipRow) continue;
            const { projectId, row } = validRow;
            if (row.taskChungTitle && !maxOrderIndexByProject.has(projectId)) {
              if (validRow.isNewProject) {
                maxOrderIndexByProject.set(projectId, 0);
              } else {
                const existingSubtasks = await tx.task.findMany({
                  where: {
                    parentTaskId: projectId,
                    taskType: 'subtask',
                    deletedAt: null,
                  },
                  orderBy: { orderIndex: 'desc' },
                  take: 1,
                  select: { orderIndex: true },
                });
                const maxIndex = existingSubtasks[0]?.orderIndex ?? 0;
                maxOrderIndexByProject.set(projectId, maxIndex);
              }
            }
          }

          // STEP 4: Create Subtasks and Individual Tasks inside transaction
          for (const validRow of validRows) {
            if ((validRow as any)._skipRow) {
              importErrors.push({
                row: validRow.row.rowIndex,
                message: `Không thể tạo do dự án mới "${validRow.row.projectName}" không tạo được`,
              });
              continue;
            }

            const { row, projectId, groupId, staffUserId, isMember } = validRow;

            const parentKey = row.taskChungTitle ? `${projectId}:${row.taskChungTitle.toLowerCase()}` : projectId;
            if (row.taskChungTitle && !createdTaskChung.has(parentKey)) {
              const currentMaxIndex =
                maxOrderIndexByProject.get(projectId) ?? 0;
              const nextOrderIndex = currentMaxIndex + 1;
              maxOrderIndexByProject.set(projectId, nextOrderIndex);

              const taskChung = await tx.task.create({
                data: {
                  title: row.taskChungTitle,
                  description: null,
                  context: 'group',
                  taskType: 'subtask',
                  ownerId: userId,
                  groupId: groupId,
                  assignedTo: null,
                  parentTaskId: projectId,
                  createdBy: userId,
                  executionStatus: 'todo',
                  approvalStatus: null,
                  requiresEvidence: false,
                  importBatchId: importBatchId,
                  invitationId: null,
                  orderIndex: nextOrderIndex,
                },
              });

              createdTaskChung.set(parentKey, {
                taskChungId: taskChung.id,
                groupId: groupId,
              });

              successCount++;
              if (validRow.isNewProject) newProjectsWithChildren.add(projectId);
            }
            if (row.taskCaNhanTitle) {
              const parentKey = row.taskChungTitle ? `${projectId}:${row.taskChungTitle.toLowerCase()}` : projectId;
              const parent = createdTaskChung.get(parentKey);
              if (!parent) {
                importErrors.push({
                  row: row.rowIndex,
                  message: `Không thể tạo do Task chung cha đã bị lỗi khi xác thực ở dòng phía trên`,
                });
                continue;
              }

              const executionStatus = isMember ? 'todo' : 'pending_assignment';

              const individualTask = await tx.task.create({
                data: {
                  title: row.taskCaNhanTitle,
                  description: null,
                  context: 'group',
                  taskType: 'individual',
                  ownerId: userId,
                  groupId: parent.groupId,
                  assignedTo: staffUserId,
                  parentTaskId: parent.taskChungId,
                  createdBy: userId,
                  executionStatus: executionStatus,
                  approvalStatus: null,
                  requiresEvidence: row.requiresEvidence ?? false,
                  startDate: row.startDate ? new Date(row.startDate + 'T00:00:00.000Z') : null,
                  dueDate: row.dueDate ? new Date(row.dueDate + 'T00:00:00.000Z') : null,
                  importBatchId: importBatchId,
                  invitationId: null,
                },
              });

              successCount++;
              if (validRow.isNewProject) newProjectsWithChildren.add(projectId);

              const notifKey = `${staffUserId}-${parent.groupId}`;
              if (!notificationMap.has(notifKey)) {
                notificationMap.set(notifKey, {
                  assigneeId: staffUserId!,
                  groupId: parent.groupId,
                  taskCount: 1,
                  firstProjectId: projectId,
                  firstSubtaskId: parent.taskChungId,
                  firstTaskId: individualTask.id,
                });
              } else {
                notificationMap.get(notifKey)!.taskCount++;
              }

              if (!isMember) {
                pendingAssignments.push({
                  taskId: individualTask.id,
                  groupId: parent.groupId,
                  staffUserId: staffUserId!,
                  staffUsername: row.staffUsername!,
                });
              }
            }
          }
        },
        { maxWait: 10000, timeout: 30000 },
      );
    }

    this.logger.log(
      `bulkImport: created ${successCount} tasks, ${importErrors.length} errors`,
    );

    // STEP 6: Create Invitations
    const invitationMap = new Map<
      string,
      {
        groupId: string;
        staffUserId: string;
        staffUsername: string;
        taskIds: string[];
      }
    >();

    for (const pa of pendingAssignments) {
      const key = `${pa.groupId}-${pa.staffUserId}`;
      if (!invitationMap.has(key)) {
        invitationMap.set(key, {
          groupId: pa.groupId,
          staffUserId: pa.staffUserId,
          staffUsername: pa.staffUsername,
          taskIds: [pa.taskId],
        });
      } else {
        invitationMap.get(key)!.taskIds.push(pa.taskId);
      }
    }

    // Create invitations and update tasks with invitationId
    for (const [key, inv] of invitationMap) {
      try {
        const invitationId = await this.createGroupInvitation(
          inv.groupId,
          inv.staffUserId,
          userId,
          inv.staffUsername,
        );

        if (invitationId) {
          // Update all tasks with this invitationId
          await this.prisma.task.updateMany({
            where: {
              id: { in: inv.taskIds },
            },
            data: {
              invitationId: invitationId,
            },
          });

          this.logger.log(
            `Invitation created for ${inv.staffUsername} → group ${inv.groupId}, ${inv.taskIds.length} tasks linked`,
          );
        } else {
          this.logger.warn(
            `Failed to create invitation for ${inv.staffUsername} → group ${inv.groupId} (unlinked tasks: ${inv.taskIds.join(', ')})`,
          );
          importErrors.push({
            row: 0,
            message: `Không gửi được lời mời tự động cho "${inv.staffUsername}" (${inv.taskIds.length} task). Vui lòng mời thủ công vào nhóm.`,
          });
        }
      } catch (err) {
        this.logger.error(
          `Error creating invitation for ${inv.staffUsername} (unlinked tasks: ${inv.taskIds.join(', ')}): ${err}`,
        );
        importErrors.push({
          row: 0,
          message: `Lỗi gửi lời mời tự động cho "${inv.staffUsername}" (${inv.taskIds.length} task). Vui lòng mời thủ công vào nhóm.`,
        });
      }
    }

    // STEP 7: Send Batch Notifications
    for (const [notifKey, notif] of notificationMap) {
      if (notif.assigneeId && notif.assigneeId !== userId) {
        this.sendBulkNotification({
          userId: notif.assigneeId,
          taskCount: notif.taskCount,
          groupId: notif.groupId,
          actorId: userId,
          projectId: notif.firstProjectId,
          subtaskId: notif.firstSubtaskId,
          taskId: notif.firstTaskId,
        }).catch((err) =>
          this.logger.warn(
            `Notification failed for ${notif.assigneeId}: ${err}`,
          ),
        );
      }
    }

    // STEP 8: Detect empty new projects (created but 0 child tasks succeeded)
    const emptyProjects: string[] = [];
    for (const [normalizedName, realProjectId] of createdProjects) {
      if (!newProjectsWithChildren.has(realProjectId)) {
        const info = newProjectsMap.get(normalizedName);
        emptyProjects.push(info?.projectName ?? normalizedName);
        this.logger.warn(
          `New project "${info?.projectName}" (${realProjectId}) has 0 child tasks — leader should review/delete`,
        );
      }
    }

    // STEP 9: Return Result
    return {
      totalRows: rows.length + parseErrors.length,
      successCount: successCount,
      failedCount: importErrors.length,
      pendingAssignmentCount: pendingAssignments.length,
      errors: importErrors,
      importBatchId: importBatchId,
      newProjectsCreated,
      emptyProjects: emptyProjects.length > 0 ? emptyProjects : undefined,
    };
  }

  /**
   * Generate Excel template for bulk import.
   * Returns a Buffer of the .xlsx file with header row and example data.
   */
  async generateImportTemplate(): Promise<Buffer> {
    const ExcelJS = await import('exceljs').then((m) => m.default ?? m);
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'VNH-TMS';
    workbook.created = new Date();

    // (a) Place detailed instructions on a dedicated guide sheet ("Hướng dẫn")
    const guideSheet = workbook.addWorksheet('Hướng dẫn');
    guideSheet.columns = [{ header: '', key: 'content', width: 100 }];
    
    const guideContent = [
      '📖 HƯỚNG DẪN IMPORT TASKS',
      '',
      '1. Dự án (Cột A — Tên dự án):',
      '   - Nếu nhập tên dự án đã có: hệ thống tự thêm Task vào dự án đó',
      '   - Nếu nhập tên dự án mới: hệ thống tự động tạo dự án mới ngay trong nhóm hiện tại',
      '   - Nếu trùng tên dự án ở nhiều nhóm, ghi rõ theo cú pháp "TênNhóm::TênDựÁn"',
      '',
      '2. Cấu trúc 3-tier hierarchy:',
      '   - Cột B (Task chung): Task cấp 2 - Subtask (shared task)',
      '   - Cột C (Task cá nhân): Task cấp 3 - Individual task (giao cho 1 staff)',
      '   - Mỗi dòng Task cá nhân cần điền cả Task chung và Task cá nhân; dòng Task chung riêng có thể để trống Task cá nhân',
      '',
      '3. Task cá nhân (cột C) BẮT BUỘC có Staff (cột D)',
      '   - Cột D: username của staff (KHÔNG phải tên hiển thị)',
      '   - Nếu staff chưa là member của nhóm, hệ thống tự gửi lời mời',
      '',
      '4. Ngày (cột E/F): YYYY-MM-DD hoặc DD/MM/YYYY; hạn chót phải bằng hoặc sau ngày bắt đầu.',
      '5. Cần minh chứng (cột G): Có/Co/Yes/X/1/True hoặc Không/Khong/No/để trống.',
      '   - Chỉ áp dụng cho Task cá nhân (cột C)',
      '   - Điền "x" nếu yêu cầu staff upload bằng chứng khi hoàn thành',
      '   - Bỏ trống nếu không yêu cầu',
      '',
      '6. Giới hạn: Tối đa 100 dòng dữ liệu/lần import',
      '',
      '⚠️ LƯU Ý QUAN TRỌNG:',
      '   - Xóa các dòng ví dụ trong sheet "Dữ liệu" trước khi nhập dữ liệu thật',
      '   - Không để placeholder [...] trong dữ liệu thật',
      '   - Dòng comment (bắt đầu bằng ⬆ hoặc ⚠️) sẽ tự động bỏ qua',
    ];
    
    guideContent.forEach((line, idx) => {
      const row = guideSheet.addRow({ content: line });
      if (idx === 0) {
        row.font = { bold: true, size: 14, color: { argb: 'FF2563EB' } };
      } else if (line.startsWith('⚠️')) {
        row.font = { bold: true, color: { argb: 'FFEA580C' } };
      } else if (line.match(/^\d+\./)) {
        row.font = { bold: true };
      }
    });

    // Flat rows keep hierarchy intact when users sort or filter in Excel.
    const sheet = workbook.addWorksheet('Dữ liệu');
    sheet.columns = [
      { header: 'Dự án', key: 'projectName', width: 30 },
      { header: 'Task chung', key: 'taskChungTitle', width: 35 },
      { header: 'Task cá nhân', key: 'taskCaNhanTitle', width: 35 },
      { header: 'Staff (username)', key: 'staffUsername', width: 22 },
      { header: 'Ngày bắt đầu (YYYY-MM-DD)', key: 'startDate', width: 24 },
      { header: 'Hạn chót (YYYY-MM-DD)', key: 'dueDate', width: 24 },
      { header: 'Cần minh chứng (Có/Không)', key: 'requiresEvidence', width: 27 },
    ];
    const headerRow = sheet.getRow(1);
    headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    headerRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2563EB' } };
    headerRow.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    [
      { projectName: 'Dự án mẫu', taskChungTitle: 'Thiết kế giao diện', taskCaNhanTitle: 'Thiết kế banner homepage', staffUsername: 'quynh', startDate: '2026-01-05', dueDate: '2026-01-12', requiresEvidence: 'Có' },
      { projectName: 'Dự án mẫu', taskChungTitle: 'Thiết kế giao diện', taskCaNhanTitle: 'Thiết kế trang chủ', staffUsername: 'vinhuser', startDate: '2026-01-06', dueDate: '2026-01-15', requiresEvidence: 'Không' },
      { projectName: 'Dự án mẫu', taskChungTitle: 'Nội dung truyền thông', taskCaNhanTitle: 'Viết bài giới thiệu', staffUsername: 'quynh', startDate: '2026-01-08', dueDate: '2026-01-20', requiresEvidence: 'Yes' },
    ].forEach((example) => {
      const row = sheet.addRow(example);
      row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEEF2FF' } };
      row.font = { italic: true, color: { argb: 'FF6B7280' } };
    });
    sheet.autoFilter = { from: 'A1', to: 'G4' };
    sheet.views = [{ state: 'frozen', ySplit: 1 }];
    const arrayBuffer = await workbook.xlsx.writeBuffer();
    return Buffer.from(arrayBuffer);
  }

  // ============================================================
  // CRON JOB — Reconcile pending_assignment tasks with invitations
  // ============================================================

  /**
   * Cron job: Reconcile tasks in pending_assignment status with invitation statuses.
   * 
   * Runs every 15 minutes to check if invitations linked to pending_assignment tasks
   * have been accepted/rejected/expired, and update task status accordingly.
   * 
   * This is 1 of 3 defensive layers to ensure tasks don't get stuck in pending_assignment:
   * 1. Real-time webhook from tms-group when invitation is accepted/rejected (ideal)
   * 2. This cron job (backup reconciliation every 15 minutes)
   * 3. Manual admin reconciliation API (last resort)
   * 
   * NEW (3-tier): Only Individual tasks can have pending_assignment status.
   */
  @Cron('0 */15 * * * *') // Every 15 minutes
  async reconcilePendingAssignments() {
    if (this.isReconciling) {
      this.logger.warn('Reconciliation already in progress — skipping overlapping run');
      return;
    }
    this.isReconciling = true;
    this.logger.log('Starting reconciliation of pending_assignment tasks...');

    try {
      // Find all tasks with pending_assignment status and linked invitation
      const pendingTasks = await this.prisma.task.findMany({
        where: {
          executionStatus: 'pending_assignment',
          invitationId: { not: null },
        },
        select: {
          id: true,
          invitationId: true,
          groupId: true,
          ownerId: true,
          assignedTo: true,
          title: true,
        },
      });

      if (pendingTasks.length === 0) {
        this.logger.log('No pending_assignment tasks to reconcile');
        return;
      }

      this.logger.log(`Found ${pendingTasks.length} pending_assignment tasks to check`);

      // Filter out tasks without groupId (defensive)
      const validTasks = pendingTasks.filter((t) => t.groupId !== null);
      if (validTasks.length === 0) {
        this.logger.log('No valid tasks with groupId to reconcile');
        return;
      }

      // Group tasks by groupId to batch API calls
      const tasksByGroup = new Map<string, typeof validTasks>();
      for (const task of validTasks) {
        if (!tasksByGroup.has(task.groupId!)) {
          tasksByGroup.set(task.groupId!, []);
        }
        tasksByGroup.get(task.groupId!)!.push(task);
      }

      let acceptedCount = 0;
      let failedCount = 0; // Changed from rejectedCount
      let errorCount = 0;

      // Track failed tasks for batch notification to leaders
      const failedTasksByOwner = new Map<
        string,
        {
          groupId?: string | null;
          items: Array<{ taskId: string; taskTitle: string; staffUsername: string; reason: string }>;
        }
      >();

      // Process each group
      for (const [groupId, tasks] of tasksByGroup) {
        try {
          // Get all invitations for this group from tms-group API
          const ownerId = tasks[0]?.ownerId || '';
          const invitations = await this.getGroupInvitations(groupId, ownerId);

          if (!invitations || invitations.length === 0) {
            this.logger.warn(`No invitations found for group ${groupId}`);
            continue;
          }

          // Build invitationId -> status map
          const invitationStatusMap = new Map<string, string>();
          for (const inv of invitations) {
            invitationStatusMap.set(inv.id, inv.status);
          }

          // Check each task
          for (const task of tasks) {
            const invitationStatus = invitationStatusMap.get(task.invitationId!);

            if (!invitationStatus) {
              this.logger.warn(
                `Invitation ${task.invitationId} not found for task ${task.id} (group ${groupId})`,
              );
              continue;
            }

            if (invitationStatus === 'accepted') {
              // Invitation accepted → activate task
              await this.prisma.task.update({
                where: { id: task.id },
                data: {
                  executionStatus: 'todo',
                  invitationId: null, // Clear invitation link
                },
              });

              this.logger.log(
                `Task ${task.id} activated (invitation accepted by ${task.assignedTo})`,
              );
              acceptedCount++;
            } else if (
              invitationStatus === 'rejected' ||
              invitationStatus === 'expired'
            ) {
              // Invitation rejected/expired → move to assignment_failed (DO NOT DELETE)
              const updatedTask = await this.prisma.task.update({
                where: { id: task.id },
                data: {
                  executionStatus: 'assignment_failed',
                  invitationId: null, // Clear invitation link
                },
                select: {
                  id: true,
                  title: true,
                  ownerId: true,
                  assignedTo: true,
                },
              });

              this.logger.log(
                `Task ${task.id} moved to assignment_failed (invitation ${invitationStatus} by ${task.assignedTo})`,
              );
              failedCount++;

              // Track for batch notification to owner (leader)
              const ownerId = updatedTask.ownerId;
              if (ownerId) {
                if (!failedTasksByOwner.has(ownerId)) {
                  failedTasksByOwner.set(ownerId, { groupId, items: [] });
                }
                failedTasksByOwner.get(ownerId)!.items.push({
                  taskId: updatedTask.id,
                  taskTitle: updatedTask.title,
                  staffUsername: updatedTask.assignedTo || 'unknown',
                  reason: invitationStatus,
                });
              }
            }
            // If status is 'pending', do nothing (wait for next reconciliation)
          }
        } catch (err) {
          this.logger.error(`Error reconciling group ${groupId}: ${err}`);
          errorCount++;
        }
      }

      // Send batch notifications to leaders about failed assignments
      for (const [ownerId, failedEntry] of failedTasksByOwner) {
        try {
          await this.sendAssignmentFailedNotification({
            userId: ownerId,
            groupId: failedEntry.groupId,
            failedTasks: failedEntry.items,
          });
          this.logger.log(
            `Sent assignment_failed notification to owner ${ownerId} for ${failedEntry.items.length} tasks`,
          );
        } catch (err) {
          this.logger.warn(
            `Failed to send assignment_failed notification to ${ownerId}: ${err}`,
          );
        }
      }

      this.logger.log(
        `Reconciliation complete: ${acceptedCount} activated, ${failedCount} failed, ${errorCount} errors`,
      );
    } catch (err) {
      this.logger.error('Reconciliation job failed', err);
    } finally {
      this.isReconciling = false;
    }
  }

  /**
   * Helper: Get all invitations for a group from tms-group API
   * Returns array of { id: string, status: 'pending' | 'accepted' | 'rejected' | 'expired' }
   */
  private async getGroupInvitations(
    groupId: string,
    ownerId?: string,
  ): Promise<Array<{ id: string; status: string }>> {
    const apiUrl = `${this.groupServiceUrl}/api/v1/groups/${encodeURIComponent(groupId)}/invitations`;

    try {
      const res = await fetch(apiUrl, {
        headers: {
          ...(ownerId ? { 'x-user-id': ownerId } : {}),
          ...(this.internalSecret
            ? { 'x-internal-secret': this.internalSecret }
            : {}),
        },
      });

      if (!res.ok) {
        this.logger.error(
          `Failed to fetch invitations for group ${groupId}: ${res.status}`,
        );
        return [];
      }

      const payload = await res.json();
      const invitations = Array.isArray(payload) ? payload : payload?.data;

      if (!Array.isArray(invitations)) {
        this.logger.warn(
          `Invalid invitations response for group ${groupId} (not an array)`,
        );
        return [];
      }

      return invitations.map((inv: any) => ({
        id: inv.id,
        status: inv.status,
      }));
    } catch (err) {
      this.logger.error(
        `Error fetching invitations for group ${groupId}: ${err}`,
      );
      return [];
    }
  }
}






