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
  UseInterceptors,
  UploadedFile,
  Res,
  StreamableFile,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiHeader,
  ApiParam,
  ApiQuery,
  ApiConsumes,
  ApiBody,
} from '@nestjs/swagger';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { GroupTaskService } from './group-task.service.js';
import {
  CreateGroupTaskDto,
  AssignGroupTaskDto,
  UpdateTaskStatusDto,
  ApproveGroupTaskDto,
  BulkImportResultDto,
} from './dto/index.js';

/** Minimal type for multer uploaded file (no @types/multer needed) */
interface UploadedFileType {
  fieldname: string;
  originalname: string;
  encoding: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

const MAX_FILE_SIZE = 5 * 1024 * 1024; // 5MB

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

  // ============================================================
  // BULK IMPORT — must be BEFORE :id routes to avoid conflict
  // ============================================================

  @Get('import/template')
  @ApiOperation({
    summary: 'Tải template Excel cho import tasks',
    description:
      'Trả về file .xlsx mẫu với header và dữ liệu ví dụ.',
  })
  @ApiResponse({ status: 200, description: 'File Excel template' })
  async downloadTemplate(@Res({ passthrough: true }) res: Response) {
    const buffer = await this.groupTaskService.generateImportTemplate();

    res.set({
      'Content-Type':
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition':
        'attachment; filename="import-tasks-template.xlsx"',
      'Content-Length': buffer.length.toString(),
    });

    return new StreamableFile(buffer);
  }

  @Post('import/preview')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: MAX_FILE_SIZE } }),
  )
  @ApiOperation({
    summary: 'Preview import tasks từ Excel (không tạo task thật)',
    description:
      'Upload file Excel để preview: validate dữ liệu, kiểm tra username, trả về danh sách task hợp lệ + lỗi. Dự án mới (chưa tồn tại) sẽ được tạo trong currentGroupId khi import thật.',
  })
  @ApiConsumes('multipart/form-data')
  @ApiQuery({
    name: 'currentGroupId',
    required: true,
    description: 'Group ID hiện tại — dự án mới sẽ được tạo trong group này',
  })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: {
        file: { type: 'string', format: 'binary' },
      },
    },
  })
  @ApiResponse({ status: 200, type: BulkImportResultDto })
  async previewImport(
    @Headers('x-user-id') uid: string | undefined,
    @Query('currentGroupId') currentGroupId: string | undefined,
    @UploadedFile() file: UploadedFileType,
  ) {
    const userId = this.getUserId(uid);
    this.validateGroupId(currentGroupId);
    this.validateImportFile(file);
    return this.groupTaskService.previewImportFile(userId, currentGroupId!, file.buffer);
  }

  @Post('import')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: MAX_FILE_SIZE } }),
  )
  @ApiOperation({
    summary: 'Import tasks từ Excel vào nhóm (owner/leader only)',
    description:
      'Upload file Excel để tạo tasks hàng loạt. Dự án mới tự động tạo trong currentGroupId. Partial import: dòng lỗi bị bỏ qua.',
  })
  @ApiConsumes('multipart/form-data')
  @ApiQuery({
    name: 'currentGroupId',
    required: true,
    description: 'Group ID hiện tại — dự án mới sẽ được tạo trong group này',
  })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: {
        file: { type: 'string', format: 'binary' },
      },
    },
  })
  @ApiResponse({ status: 201, type: BulkImportResultDto })
  async importTasks(
    @Headers('x-user-id') uid: string | undefined,
    @Query('currentGroupId') currentGroupId: string | undefined,
    @Query('allowCrossGroup') allowCrossGroup: string | undefined,
    @UploadedFile() file: UploadedFileType,
  ) {
    const userId = this.getUserId(uid);
    this.validateGroupId(currentGroupId);
    this.validateImportFile(file);
    return this.groupTaskService.bulkImportGroupTasks(
      userId,
      currentGroupId!,
      file.buffer,
      allowCrossGroup === 'true',
    );
  }

  // ============================================================
  // CRUD — dynamic :id routes
  // ============================================================

  @Get(':id')
  @ApiOperation({ summary: 'Xem chi tiết group task' })
  @ApiParam({ name: 'id', description: 'Task ID (UUID)' })
  async findOne(
    @Headers('x-user-id') uid: string | undefined,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.groupTaskService.findOneGroupTask(id, this.getUserId(uid));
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

  // ─── Import Validation Helpers ───

  private validateImportFile(file: UploadedFileType | undefined): void {
    if (!file) {
      throw new BadRequestException('File Excel là bắt buộc');
    }
    const validMimes = [
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/vnd.ms-excel',
    ];
    const hasValidExt = /\.(xlsx|xls)$/i.test(file.originalname || '');
    if (!validMimes.includes(file.mimetype) && !hasValidExt) {
      throw new BadRequestException(
        'Chỉ chấp nhận file Excel (.xlsx hoặc .xls)',
      );
    }
    if (file.size > MAX_FILE_SIZE) {
      throw new BadRequestException(
        `File quá lớn (${(file.size / 1024 / 1024).toFixed(1)}MB). Tối đa 5MB.`,
      );
    }
  }

  private validateGroupId(groupId: string | undefined): void {
    if (!groupId) {
      throw new BadRequestException('groupId là bắt buộc');
    }
    const uuidRegex =
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    if (!uuidRegex.test(groupId)) {
      throw new BadRequestException('groupId phải là UUID hợp lệ');
    }
  }
}
