import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  Headers,
  Query,
  ParseUUIDPipe,
  BadRequestException,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiHeader,
  ApiParam,
  ApiQuery,
} from '@nestjs/swagger';
import { GroupTaskService } from './group-task.service.js';
import {
  CreateGroupTaskDto,
  AssignGroupTaskDto,
  UpdateTaskStatusDto,
  ApproveGroupTaskDto,
} from './dto/index.js';

@ApiTags('Group Tasks')
@ApiHeader({
  name: 'x-user-id',
  description: 'User ID (UUID)',
  required: true,
})
@Controller('tasks/groups')
export class GroupTaskController {
  constructor(private readonly groupTaskService: GroupTaskService) {}

  private getUserId(h: string | undefined): string {
    if (!h) throw new BadRequestException('Header x-user-id là bắt buộc');
    return h;
  }

  @Post()
  @ApiOperation({ summary: 'Tạo group task (leader only)' })
  @ApiResponse({ status: 201, description: 'Task đã tạo' })
  async create(
    @Headers('x-user-id') uid: string | undefined,
    @Body() dto: CreateGroupTaskDto,
  ) {
    return this.groupTaskService.createGroupTask(this.getUserId(uid), dto);
  }

  @Get()
  @ApiOperation({ summary: 'Lấy danh sách tasks trong nhóm' })
  @ApiQuery({ name: 'groupId', required: true, description: 'Group ID (UUID)' })
  @ApiResponse({ status: 200, description: 'Danh sách tasks' })
  async findAll(
    @Headers('x-user-id') uid: string | undefined,
    @Query('groupId') groupId: string,
  ) {
    if (!groupId) throw new BadRequestException('groupId là bắt buộc');
    return this.groupTaskService.findGroupTasks(this.getUserId(uid), groupId);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Xem chi tiết group task' })
  @ApiParam({ name: 'id', description: 'Task ID (UUID)' })
  async findOne(
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.groupTaskService.findOneGroupTask(id);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Cập nhật title/description (leader only)' })
  @ApiParam({ name: 'id', description: 'Task ID (UUID)' })
  async update(
    @Headers('x-user-id') uid: string | undefined,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: { title?: string; description?: string },
  ) {
    return this.groupTaskService.updateGroupTask(this.getUserId(uid), id, dto);
  }

  @Patch(':id/assign')
  @ApiOperation({ summary: 'Gán task cho staff (leader only)' })
  @ApiParam({ name: 'id', description: 'Task ID (UUID)' })
  async assign(
    @Headers('x-user-id') uid: string | undefined,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: AssignGroupTaskDto,
  ) {
    return this.groupTaskService.assignGroupTask(this.getUserId(uid), id, dto);
  }

  @Patch(':id/status')
  @ApiOperation({ summary: 'Cập nhật trạng thái task' })
  @ApiParam({ name: 'id', description: 'Task ID (UUID)' })
  async updateStatus(
    @Headers('x-user-id') uid: string | undefined,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateTaskStatusDto,
  ) {
    return this.groupTaskService.updateGroupTaskStatus(this.getUserId(uid), id, dto);
  }

  @Patch(':id/approve')
  @ApiOperation({ summary: 'Phê duyệt hoặc từ chối task (leader only)' })
  @ApiParam({ name: 'id', description: 'Task ID (UUID)' })
  async approve(
    @Headers('x-user-id') uid: string | undefined,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: ApproveGroupTaskDto,
  ) {
    return this.groupTaskService.approveGroupTask(this.getUserId(uid), id, dto);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Xóa group task (leader only)' })
  @ApiParam({ name: 'id', description: 'Task ID (UUID)' })
  async remove(
    @Headers('x-user-id') uid: string | undefined,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.groupTaskService.deleteGroupTask(this.getUserId(uid), id);
  }
}
