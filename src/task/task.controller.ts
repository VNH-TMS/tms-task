import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  Headers,
  ParseUUIDPipe,
  BadRequestException,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiHeader,
  ApiQuery,
  ApiParam,
} from '@nestjs/swagger';
import { TaskService } from './task.service.js';
import {
  CreatePersonalTaskDto,
  UpdatePersonalTaskDto,
  UpdateTaskStatusDto,
  ExecutionStatus,
} from './dto/index.js';

@ApiTags('Personal Tasks')
@ApiHeader({
  name: 'x-user-id',
  description: 'User ID (UUID) — sẽ thay bằng JWT Keycloak sau',
  required: true,
  example: '550e8400-e29b-41d4-a716-446655440000',
})
@Controller('tasks/personal')
export class TaskController {
  constructor(private readonly taskService: TaskService) {}

  /**
   * Extract userId from request header (legacy fallback before JWT)
   */
  private getUserId(userIdHeader: string | undefined): string {
    if (!userIdHeader) {
      throw new BadRequestException(
        'Header x-user-id là bắt buộc. Truyền UUID của user.',
      );
    }
    return userIdHeader;
  }

  // ─────────────────────────────────────────
  // CREATE
  // ─────────────────────────────────────────

  @Post()
  @ApiOperation({ summary: 'Tạo task cá nhân mới' })
  @ApiResponse({ status: 201, description: 'Task đã tạo thành công' })
  @ApiResponse({ status: 400, description: 'Dữ liệu không hợp lệ' })
  async create(
    @Headers('x-user-id') userIdHeader: string | undefined,
    @Body() dto: CreatePersonalTaskDto,
  ) {
    const userId = this.getUserId(userIdHeader);
    return this.taskService.createPersonalTask(userId, dto);
  }

  // ─────────────────────────────────────────
  // READ
  // ─────────────────────────────────────────

  @Get()
  @ApiOperation({ summary: 'Lấy danh sách personal tasks' })
  @ApiQuery({
    name: 'status',
    required: false,
    enum: ExecutionStatus,
    description: 'Filter theo trạng thái',
  })
  @ApiQuery({
    name: 'sortBy',
    required: false,
    enum: ['createdAt', 'updatedAt'],
    description: 'Sắp xếp theo field',
  })
  @ApiQuery({
    name: 'sortOrder',
    required: false,
    enum: ['asc', 'desc'],
    description: 'Thứ tự sắp xếp',
  })
  @ApiQuery({
    name: 'page',
    required: false,
    type: Number,
    description: 'Trang (mặc định: 1)',
  })
  @ApiQuery({
    name: 'limit',
    required: false,
    type: Number,
    description: 'Số items/trang (mặc định: 50)',
  })
  @ApiResponse({ status: 200, description: 'Danh sách tasks' })
  async findAll(
    @Headers('x-user-id') userIdHeader: string | undefined,
    @Query('status') status?: ExecutionStatus,
    @Query('sortBy') sortBy?: 'createdAt' | 'updatedAt',
    @Query('sortOrder') sortOrder?: 'asc' | 'desc',
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    const userId = this.getUserId(userIdHeader);
    return this.taskService.findAllPersonalTasks(userId, {
      status,
      sortBy,
      sortOrder,
      page: page ? parseInt(page, 10) : undefined,
      limit: limit ? parseInt(limit, 10) : undefined,
    });
  }

  @Get(':id')
  @ApiOperation({ summary: 'Xem chi tiết 1 personal task' })
  @ApiParam({ name: 'id', description: 'Task ID (UUID)' })
  @ApiResponse({ status: 200, description: 'Chi tiết task' })
  @ApiResponse({ status: 404, description: 'Task không tìm thấy' })
  @ApiResponse({ status: 403, description: 'Không có quyền' })
  async findOne(
    @Headers('x-user-id') userIdHeader: string | undefined,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    const userId = this.getUserId(userIdHeader);
    return this.taskService.findOnePersonalTask(userId, id);
  }

  // ─────────────────────────────────────────
  // UPDATE
  // ─────────────────────────────────────────

  @Patch(':id')
  @ApiOperation({ summary: 'Cập nhật title/description' })
  @ApiParam({ name: 'id', description: 'Task ID (UUID)' })
  @ApiResponse({ status: 200, description: 'Task đã cập nhật' })
  async update(
    @Headers('x-user-id') userIdHeader: string | undefined,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdatePersonalTaskDto,
  ) {
    const userId = this.getUserId(userIdHeader);
    return this.taskService.updatePersonalTask(userId, id, dto);
  }

  @Patch(':id/status')
  @ApiOperation({ summary: 'Chuyển trạng thái task (todo ↔ processing ↔ done)' })
  @ApiParam({ name: 'id', description: 'Task ID (UUID)' })
  @ApiResponse({ status: 200, description: 'Trạng thái đã cập nhật' })
  @ApiResponse({
    status: 400,
    description: 'Transition không hợp lệ',
  })
  async updateStatus(
    @Headers('x-user-id') userIdHeader: string | undefined,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateTaskStatusDto,
  ) {
    const userId = this.getUserId(userIdHeader);
    return this.taskService.updatePersonalTaskStatus(userId, id, dto);
  }

  // ─────────────────────────────────────────
  // DELETE
  // ─────────────────────────────────────────

  @Delete(':id')
  @ApiOperation({ summary: 'Xóa personal task' })
  @ApiParam({ name: 'id', description: 'Task ID (UUID)' })
  @ApiResponse({ status: 200, description: 'Task đã xóa' })
  @ApiResponse({ status: 404, description: 'Task không tìm thấy' })
  async remove(
    @Headers('x-user-id') userIdHeader: string | undefined,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    const userId = this.getUserId(userIdHeader);
    return this.taskService.removePersonalTask(userId, id);
  }
}
