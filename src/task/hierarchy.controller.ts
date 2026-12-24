import {
  Controller,
  Post,
  Get,
  Delete,
  Patch,
  Body,
  Param,
  Query,
  Headers,
  UnauthorizedException,
  ForbiddenException,
} from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
import { ApiTags, ApiOperation, ApiResponse, ApiHeader } from '@nestjs/swagger';
import { HierarchyService } from './hierarchy.service.js';
import {
  CreateSubtaskDto,
  CreateIndividualTaskDto,
  UploadEvidenceDto,
  AddStaffToSubtaskDto,
  RejectTaskDto,
  UpdateIndividualStatusDto,
} from './dto/index.js';

@ApiTags('Task Hierarchy (3-Tier)')
@Controller('tasks/hierarchy')
export class HierarchyController {
  constructor(private readonly hierarchyService: HierarchyService) {}

  // ============================================================
  // Group Task (Project) CRUD
  // ============================================================

  /**
   * List all projects (group tasks) for a group
   * GET /tasks/hierarchy/group-tasks?groupId=xxx
   */
  @Get('group-tasks')
  @ApiOperation({
    summary: 'List Group Tasks (Projects)',
    description: 'Get all top-level group tasks (projects) for a given group.',
  })
  @ApiHeader({ name: 'x-user-id', required: true })
  @ApiResponse({ status: 200, description: 'Projects retrieved successfully' })
  async listGroupTasks(
    @Headers('x-user-id') userId: string | undefined,
    @Query('groupId') groupId: string,
  ) {
    if (!userId) {
      throw new UnauthorizedException('x-user-id header is required');
    }
    if (!groupId) {
      return [];
    }
    return this.hierarchyService.findProjectsByGroupId(groupId, userId);
  }

  /**
   * Create a new project (group task)
   * POST /tasks/hierarchy/group-tasks
   */
  @Post('group-tasks')
  @ApiOperation({
    summary: 'Create Group Task (Project)',
    description: 'Create a new top-level group task (project) for a group.',
  })
  @ApiHeader({ name: 'x-user-id', required: true })
  @ApiResponse({ status: 201, description: 'Project created successfully' })
  async createGroupTask(
    @Headers('x-user-id') userId: string | undefined,
    @Body()
    body: {
      groupId: string;
      title: string;
      description?: string;
      startDate?: string | null;
      dueDate?: string | null;
    },
  ) {
    if (!userId) {
      throw new UnauthorizedException('x-user-id header is required');
    }
    return this.hierarchyService.createProject(
      body.groupId,
      body.title,
      userId,
      body.description,
      body.startDate,
      body.dueDate,
    );
  }

  // ============================================================
  // Subtask (Level 2) CRUD
  // ============================================================

  /**
   * Create a Subtask (Level 2: Phase/Milestone) under a Group Task
   * POST /tasks/hierarchy/subtasks
   */
  @Post('subtasks')
  @ApiOperation({
    summary: 'Create Subtask (Level 2)',
    description:
      'Leader creates a subtask (phase/milestone) under a group task. ' +
      'Subtask is not assigned to anyone, it contains individual tasks.',
  })
  @ApiHeader({ name: 'x-user-id', required: true })
  @ApiResponse({ status: 201, description: 'Subtask created successfully' })
  @ApiResponse({ status: 403, description: 'Only group owner can create subtasks' })
  @ApiResponse({ status: 404, description: 'Parent group task not found' })
  async createSubtask(
    @Headers('x-user-id') userId: string | undefined,
    @Body() dto: CreateSubtaskDto,
  ) {
    if (!userId) {
      throw new UnauthorizedException('x-user-id header is required');
    }
    return this.hierarchyService.createSubtask(dto, userId);
  }

  /**
   * Create an Individual Task (Level 3) under a Subtask
   * POST /tasks/hierarchy/individual-tasks
   */
  @Post('individual-tasks')
  @ApiOperation({
    summary: 'Create Individual Task (Level 3)',
    description:
      'Leader creates an individual task under a subtask and assigns it to a staff member. ' +
      'This is the actual work unit that requires approval.',
  })
  @ApiHeader({ name: 'x-user-id', required: true })
  @ApiResponse({ status: 201, description: 'Individual task created successfully' })
  @ApiResponse({ status: 403, description: 'Only group owner can create individual tasks' })
  @ApiResponse({ status: 404, description: 'Parent subtask not found' })
  async createIndividualTask(
    @Headers('x-user-id') userId: string | undefined,
    @Body() dto: CreateIndividualTaskDto,
  ) {
    if (!userId) {
      throw new UnauthorizedException('x-user-id header is required');
    }
    return this.hierarchyService.createIndividualTask(dto, userId);
  }

  /**
   * Get full hierarchy tree for a group task
   * GET /tasks/hierarchy/group-tasks/:id/tree
   */
  @Get('group-tasks/:id/tree')
  @ApiOperation({
    summary: 'Get Group Task Tree',
    description:
      'Get complete 3-tier hierarchy: Group Task → Subtasks → Individual Tasks. Pass ?slim=1 to omit multi-MB base64 evidence payloads.',
  })
  @ApiHeader({ name: 'x-user-id', required: true })
  @ApiResponse({ status: 200, description: 'Hierarchy tree retrieved successfully' })
  @ApiResponse({ status: 404, description: 'Group task not found' })
  async getGroupTaskTree(
    @Headers('x-user-id') userId: string | undefined,
    @Param('id') groupTaskId: string,
    @Query('slim') slim?: string,
  ) {
    if (!userId) {
      throw new UnauthorizedException('x-user-id header is required');
    }
    const isSlim = slim === '1' || slim === 'true';
    return this.hierarchyService.getGroupTaskTree(groupTaskId, userId, isSlim);
  }

  @Get('group-tasks/:id/stats')
  @ApiOperation({
    summary: 'Get Project Statistics & Deadline Health',
  })
  @ApiHeader({ name: 'x-user-id', required: true })
  async getProjectStats(
    @Headers('x-user-id') userId: string | undefined,
    @Param('id') groupTaskId: string,
  ) {
    if (!userId) {
      throw new UnauthorizedException('x-user-id header is required');
    }
    return this.hierarchyService.getProjectStatistics(groupTaskId, userId);
  }

  /**
   * Get all subtasks for a group task
   * GET /tasks/hierarchy/group-tasks/:id/subtasks
   */
  @Get('group-tasks/:id/subtasks')
  @ApiOperation({
    summary: 'Get Subtasks',
    description: 'Get all subtasks (phases) for a group task',
  })
  @ApiHeader({ name: 'x-user-id', required: true })
  @ApiResponse({ status: 200, description: 'Subtasks retrieved successfully' })
  async getSubtasks(
    @Headers('x-user-id') userId: string | undefined,
    @Param('id') groupTaskId: string,
  ) {
    if (!userId) {
      throw new UnauthorizedException('x-user-id header is required');
    }
    return this.hierarchyService.getSubtasks(groupTaskId, userId);
  }

  /**
   * Get all individual tasks for a subtask
   * GET /tasks/hierarchy/subtasks/:id/individual-tasks
   */
  @Get('subtasks/:id/individual-tasks')
  @ApiOperation({
    summary: 'Get Individual Tasks',
    description: 'Get all individual tasks for a subtask',
  })
  @ApiHeader({ name: 'x-user-id', required: true })
  @ApiResponse({ status: 200, description: 'Individual tasks retrieved successfully' })
  async getIndividualTasks(
    @Headers('x-user-id') userId: string | undefined,
    @Param('id') subtaskId: string,
  ) {
    if (!userId) {
      throw new UnauthorizedException('x-user-id header is required');
    }
    return this.hierarchyService.getIndividualTasks(subtaskId, userId);
  }

  /**
   * Upload evidence/proof for an individual task
   * POST /tasks/hierarchy/evidence
   */
  @Post('evidence')
  @ApiOperation({
    summary: 'Upload Evidence',
    description:
      'Staff uploads evidence (image/file URL) for a task that requires proof. ' +
      'Evidence must be uploaded before marking task as done if requiresEvidence=true.',
  })
  @ApiHeader({ name: 'x-user-id', required: true })
  @ApiResponse({ status: 200, description: 'Evidence uploaded successfully' })
  @ApiResponse({ status: 403, description: 'Only assigned staff can upload evidence' })
  @ApiResponse({ status: 400, description: 'Task does not require evidence' })
  async uploadEvidence(
    @Headers('x-user-id') userId: string | undefined,
    @Body() dto: UploadEvidenceDto,
  ) {
    if (!userId) {
      throw new UnauthorizedException('x-user-id header is required');
    }
    return this.hierarchyService.uploadEvidence(dto, userId);
  }

  /**
   * Add staff member to a subtask
   * POST /tasks/hierarchy/subtasks/:id/members
   */
  @Post('subtasks/:id/members')
  @ApiOperation({
    summary: 'Add Staff to Subtask',
    description:
      'Group owner adds a staff member to a subtask. ' +
      'Staff must be added before individual tasks can be created for them.',
  })
  @ApiHeader({ name: 'x-user-id', required: true })
  @ApiResponse({ status: 201, description: 'Staff added to subtask successfully' })
  @ApiResponse({ status: 403, description: 'Only group owner can add staff' })
  @ApiResponse({ status: 400, description: 'Staff already in subtask' })
  async addStaffToSubtask(
    @Headers('x-user-id') userId: string | undefined,
    @Param('id') subtaskId: string,
    @Body() dto: AddStaffToSubtaskDto,
  ) {
    if (!userId) {
      throw new UnauthorizedException('x-user-id header is required');
    }
    return this.hierarchyService.addStaffToSubtask(subtaskId, dto.userId, userId);
  }

  /**
   * Remove staff member from a subtask
   * DELETE /tasks/hierarchy/subtasks/:id/members/:userId
   */
  @Delete('subtasks/:id/members/:userId')
  @ApiOperation({
    summary: 'Remove Staff from Subtask',
    description: 'Group owner removes a staff member from a subtask.',
  })
  @ApiHeader({ name: 'x-user-id', required: true })
  @ApiResponse({ status: 200, description: 'Staff removed from subtask successfully' })
  @ApiResponse({ status: 403, description: 'Only group owner can remove staff' })
  async removeStaffFromSubtask(
    @Headers('x-user-id') userId: string | undefined,
    @Param('id') subtaskId: string,
    @Param('userId') staffId: string,
  ) {
    if (!userId) {
      throw new UnauthorizedException('x-user-id header is required');
    }
    return this.hierarchyService.removeStaffFromSubtask(
      subtaskId,
      staffId,
      userId,
    );
  }

  /**
   * Get all staff members for a subtask
   * GET /tasks/hierarchy/subtasks/:id/members
   */
  @Get('subtasks/:id/members')
  @ApiOperation({
    summary: 'Get Subtask Members',
    description: 'Get list of all staff members assigned to a subtask.',
  })
  @ApiResponse({ status: 200, description: 'Members retrieved successfully' })
  async getSubtaskMembers(@Param('id') subtaskId: string) {
    return this.hierarchyService.getSubtaskMembers(subtaskId);
  }

  /**
   * Staff submits individual task for approval
   * POST /tasks/hierarchy/individual-tasks/:id/submit
   */
  @Post('individual-tasks/:id/submit')
  @ApiOperation({
    summary: 'Submit Task for Approval',
    description:
      'Staff submits their individual task for owner approval. ' +
      'Evidence must be uploaded first if requiresEvidence=true.',
  })
  @ApiHeader({ name: 'x-user-id', required: true })
  @ApiResponse({ status: 200, description: 'Task submitted for approval' })
  @ApiResponse({ status: 403, description: 'Only assigned staff can submit' })
  @ApiResponse({ status: 400, description: 'Evidence required but not uploaded' })
  async submitIndividualTask(
    @Headers('x-user-id') userId: string | undefined,
    @Param('id') taskId: string,
  ) {
    if (!userId) {
      throw new UnauthorizedException('x-user-id header is required');
    }
    return this.hierarchyService.submitIndividualTaskForApproval(taskId, userId);
  }

  /**
   * Owner approves individual task
   * POST /tasks/hierarchy/individual-tasks/:id/approve
   */
  @Post('individual-tasks/:id/approve')
  @ApiOperation({
    summary: 'Approve Individual Task',
    description:
      'Group owner approves a submitted individual task. ' +
      'Task status changes to approved and done.',
  })
  @ApiHeader({ name: 'x-user-id', required: true })
  @ApiResponse({ status: 200, description: 'Task approved successfully' })
  @ApiResponse({ status: 403, description: 'Only group owner can approve' })
  @ApiResponse({ status: 400, description: 'Task already approved or missing evidence' })
  async approveIndividualTask(
    @Headers('x-user-id') userId: string | undefined,
    @Param('id') taskId: string,
  ) {
    if (!userId) {
      throw new UnauthorizedException('x-user-id header is required');
    }
    return this.hierarchyService.approveIndividualTask(taskId, userId);
  }

  /**
   * Owner rejects individual task
   * POST /tasks/hierarchy/individual-tasks/:id/reject
   */
  @Post('individual-tasks/:id/reject')
  @ApiOperation({
    summary: 'Reject Individual Task',
    description:
      'Group owner rejects a submitted task with feedback. ' +
      'Staff must rework and resubmit.',
  })
  @ApiHeader({ name: 'x-user-id', required: true })
  @ApiResponse({ status: 200, description: 'Task rejected with feedback' })
  @ApiResponse({ status: 403, description: 'Only group owner can reject' })
  @ApiResponse({ status: 400, description: 'Feedback is required' })
  async rejectIndividualTask(
    @Headers('x-user-id') userId: string | undefined,
    @Param('id') taskId: string,
    @Body() dto: RejectTaskDto,
  ) {
    if (!userId) {
      throw new UnauthorizedException('x-user-id header is required');
    }
    return this.hierarchyService.rejectIndividualTask(
      taskId,
      userId,
      dto.feedback,
    );
  }

  /**
   * Staff updates individual task status
   * PATCH /tasks/hierarchy/individual-tasks/:id/status
   */
  @Patch('individual-tasks/:id/status')
  @ApiOperation({
    summary: 'Update Individual Task Status',
    description:
      'Staff updates their task execution status (todo → processing). ' +
      'Cannot set to done directly, must use submit endpoint.',
  })
  @ApiHeader({ name: 'x-user-id', required: true })
  @ApiResponse({ status: 200, description: 'Status updated successfully' })
  @ApiResponse({ status: 403, description: 'Only assigned staff can update' })
  @ApiResponse({ status: 400, description: 'Invalid status transition' })
  async updateIndividualTaskStatus(
    @Headers('x-user-id') userId: string | undefined,
    @Param('id') taskId: string,
    @Body() dto: UpdateIndividualStatusDto,
  ) {
    if (!userId) {
      throw new UnauthorizedException('x-user-id header is required');
    }
    return this.hierarchyService.updateIndividualTaskStatus(
      taskId,
      userId,
      dto.status,
    );
  }

  // ============================================================
  // Phase 5: Soft Delete, Restore, Cascade Complete
  // ============================================================

  @Delete(':id/soft-delete')
  @ApiOperation({ summary: 'Soft delete a task and cascade to children' })
  @ApiHeader({ name: 'x-user-id', required: true })
  @ApiResponse({ status: 200, description: 'Task soft deleted' })
  async softDeleteTask(
    @Headers('x-user-id') userId: string | undefined,
    @Param('id') taskId: string,
  ) {
    if (!userId) {
      throw new UnauthorizedException('x-user-id header is required');
    }
    return this.hierarchyService.softDeleteTask(taskId, userId);
  }

  @Patch(':id/restore')
  @ApiOperation({ summary: 'Restore a soft-deleted task and its children' })
  @ApiHeader({ name: 'x-user-id', required: true })
  @ApiResponse({ status: 200, description: 'Task restored' })
  async restoreTask(
    @Headers('x-user-id') userId: string | undefined,
    @Param('id') taskId: string,
  ) {
    if (!userId) {
      throw new UnauthorizedException('x-user-id header is required');
    }
    return this.hierarchyService.restoreTask(taskId, userId);
  }

  @Patch(':id/cascade-complete')
  @ApiOperation({ summary: 'Mark task and all children as done' })
  @ApiHeader({ name: 'x-user-id', required: true })
  @ApiResponse({ status: 200, description: 'Task and children completed' })
  async cascadeComplete(
    @Headers('x-user-id') userId: string | undefined,
    @Param('id') taskId: string,
  ) {
    if (!userId) {
      throw new UnauthorizedException('x-user-id header is required');
    }
    return this.hierarchyService.cascadeComplete(taskId, userId);
  }

  // ============================================================
  // Project Member CRUD
  // ============================================================

  @Get('group-tasks/:id/members')
  @ApiOperation({ summary: 'Get project members' })
  @ApiHeader({ name: 'x-user-id', required: true })
  getProjectMembers(
    @Param('id') id: string,
    @Headers('x-user-id') userId: string | undefined,
  ) {
    if (!userId) {
      throw new UnauthorizedException('x-user-id header is required');
    }
    return this.hierarchyService.getProjectMembers(id, userId);
  }

  @Post('group-tasks/:id/members')
  @ApiOperation({ summary: 'Add a member to a project' })
  @ApiHeader({ name: 'x-user-id', required: true })
  addProjectMember(
    @Param('id') id: string,
    @Body() body: { userId: string },
    @Headers('x-user-id') userId: string | undefined,
  ) {
    if (!userId) {
      throw new UnauthorizedException('x-user-id header is required');
    }
    return this.hierarchyService.addProjectMember(id, body.userId, userId);
  }

  @Delete('group-tasks/:id/members/:userId')
  @ApiOperation({ summary: 'Remove a member from a project' })
  @ApiHeader({ name: 'x-user-id', required: true })
  removeProjectMember(
    @Param('id') id: string,
    @Param('userId') memberId: string,
    @Headers('x-user-id') userId: string,
  ) {
    return this.hierarchyService.removeProjectMember(id, memberId, userId);
  }

  // ============================================================
  // Single-item CRUD: Subtasks
  // ============================================================

  @Get('subtasks/:id')
  @ApiOperation({ summary: 'Get a single subtask by ID' })
  @ApiHeader({ name: 'x-user-id', required: true })
  async getSubtaskById(
    @Headers('x-user-id') userId: string | undefined,
    @Param('id') id: string,
  ) {
    if (!userId) {
      throw new UnauthorizedException('x-user-id header is required');
    }
    return this.hierarchyService.getSubtaskById(id, userId);
  }

  @Patch('subtasks/:id')
  @ApiOperation({ summary: 'Update a subtask' })
  @ApiHeader({ name: 'x-user-id', required: true })
  async updateSubtask(
    @Param('id') id: string,
    @Body() body: Record<string, any>,
    @Headers('x-user-id') userId: string | undefined,
  ) {
    if (!userId) {
      throw new UnauthorizedException('x-user-id header is required');
    }
    return this.hierarchyService.updateSubtask(id, body, userId);
  }

  @Delete('subtasks/:id')
  @ApiOperation({ summary: 'Delete a subtask (soft delete)' })
  @ApiHeader({ name: 'x-user-id', required: true })
  async deleteSubtask(
    @Param('id') id: string,
    @Headers('x-user-id') userId: string | undefined,
  ) {
    if (!userId) {
      throw new UnauthorizedException('x-user-id header is required');
    }
    return this.hierarchyService.deleteSubtask(id, userId);
  }

  // ============================================================
  // Single-item CRUD: Individual Tasks
  // ============================================================

  @Get('individual-tasks/:id')
  @ApiOperation({ summary: 'Get a single individual task by ID' })
  @ApiHeader({ name: 'x-user-id', required: true })
  async getIndividualTaskById(
    @Headers('x-user-id') userId: string | undefined,
    @Param('id') id: string,
  ) {
    if (!userId) {
      throw new UnauthorizedException('x-user-id header is required');
    }
    return this.hierarchyService.getIndividualTaskById(id, userId);
  }

  @Patch('individual-tasks/:id')
  @ApiOperation({ summary: 'Update an individual task' })
  @ApiHeader({ name: 'x-user-id', required: true })
  async updateIndividualTask(
    @Param('id') id: string,
    @Body() body: Record<string, any>,
    @Headers('x-user-id') userId: string | undefined,
  ) {
    if (!userId) {
      throw new UnauthorizedException('x-user-id header is required');
    }
    return this.hierarchyService.updateIndividualTask(id, body, userId);
  }

  @Delete('individual-tasks/:id')
  @ApiOperation({ summary: 'Delete an individual task (soft delete)' })
  @ApiHeader({ name: 'x-user-id', required: true })
  async deleteIndividualTask(
    @Param('id') id: string,
    @Headers('x-user-id') userId: string | undefined,
  ) {
    if (!userId) {
      throw new UnauthorizedException('x-user-id header is required');
    }
    return this.hierarchyService.deleteIndividualTask(id, userId);
  }

  // ============================================================
  // Admin Portal Overview & Audit Logs (x-internal-secret only)
  // ============================================================

  private assertInternalAdminSecret(secretHeader: string | undefined) {
    const expected = process.env.INTERNAL_SECRET || '';
    if (!secretHeader || !expected) {
      throw new ForbiddenException('Yêu cầu khóa nội bộ quản trị viên hợp lệ');
    }
    const a = Buffer.from(secretHeader);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new ForbiddenException('Khóa nội bộ quản trị viên không hợp lệ');
    }
  }

  @Get('admin/overview')
  @ApiOperation({ summary: 'Admin: Platform-wide task & project overview metrics' })
  async getAdminOverview(
    @Headers('x-internal-secret') internalSecret: string | undefined,
  ) {
    this.assertInternalAdminSecret(internalSecret);
    return this.hierarchyService.getAdminPlatformOverview();
  }

  @Get('admin/audit-logs')
  @ApiOperation({ summary: 'Admin: Unified administrative and workflow audit logs' })
  async getAdminAuditLogs(
    @Headers('x-internal-secret') internalSecret: string | undefined,
    @Query('limit') limitRaw?: string,
  ) {
    this.assertInternalAdminSecret(internalSecret);
    const limit = Math.min(Math.max(Number(limitRaw) || 80, 10), 250);
    return this.hierarchyService.getAdminAuditFeed(limit);
  }

  @Post('admin/audit-logs')
  @ApiOperation({ summary: 'Admin: Record an administrative audit log entry' })
  async createAdminAuditLog(
    @Headers('x-internal-secret') internalSecret: string | undefined,
    @Body()
    body: {
      actorId: string;
      actorUsername: string;
      action: string;
      targetType: string;
      targetId?: string | null;
      targetLabel?: string | null;
      details?: string | null;
    },
  ) {
    this.assertInternalAdminSecret(internalSecret);
    return this.hierarchyService.recordAdminAuditLog(body);
  }
}
