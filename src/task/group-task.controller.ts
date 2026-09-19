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
    if (!h) throw new BadRequestException('Header x-user-id lÃ  báº¯t buá»™c');
    return h;
  }

  @Post()
  @ApiOperation({ summary: 'Táº¡o group task (leader only)' })
  @ApiResponse({ status: 201, description: 'Task Ä‘Ã£ táº¡o' })
  async create(
    @Headers('x-user-id') uid: string | undefined,
    @Body() dto: CreateGroupTaskDto,
  ) {
    return this.groupTaskService.createGroupTask(this.getUserId(uid), dto);
  }

  @Get()
  @ApiOperation({ summary: 'Láº¥y danh sÃ¡ch tasks trong nhÃ³m' })
  @ApiQuery({ name: 'groupId', required: true, description: 'Group ID (UUID)' })
  @ApiResponse({ status: 200, description: 'Danh sÃ¡ch tasks' })
  async findAll(
    @Headers('x-user-id') uid: string | undefined,
    @Query('groupId') groupId: string,
  ) {
    if (!groupId) throw new BadRequestException('groupId lÃ  báº¯t buá»™c');
    return this.groupTaskService.findGroupTasks(this.getUserId(uid), groupId);
  }

  // ============================================================
  // BULK IMPORT â€” must be BEFORE :id routes to avoid conflict
  // ============================================================

  @Get('import/template')
  @ApiOperation({
    summary: 'Táº£i template Excel cho import tasks',
    description:
      'Tráº£ vá» file .xlsx máº«u vá»›i header vÃ  dá»¯ liá»‡u vÃ­ dá»¥.',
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
    summary: 'Preview import tasks tá»« Excel (khÃ´ng táº¡o task tháº­t)',
    description:
      'Upload file Excel Ä‘á»ƒ preview: validate dá»¯ liá»‡u, kiá»ƒm tra username, tráº£ vá» danh sÃ¡ch task há»£p lá»‡ + lá»—i.',
  })
  @ApiConsumes('multipart/form-data')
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
    @UploadedFile() file: UploadedFileType,
  ) {
    const userId = this.getUserId(uid);
    this.validateImportFile(file);
    return this.groupTaskService.previewImportFile(userId, file.buffer);
  }

  @Post('import')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: MAX_FILE_SIZE } }),
  )
  @ApiOperation({
    summary: 'Import tasks tá»« Excel vÃ o nhÃ³m (owner/leader only)',
    description:
      'Upload file Excel Ä‘á»ƒ táº¡o tasks hÃ ng loáº¡t. Partial import: dÃ²ng lá»—i bá»‹ bá» qua.',
  })
  @ApiConsumes('multipart/form-data')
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
    @UploadedFile() file: UploadedFileType,
  ) {
    const userId = this.getUserId(uid);
    this.validateImportFile(file);
    return this.groupTaskService.bulkImportGroupTasks(userId, file.buffer);
  }

  // ============================================================
  // CRUD â€” dynamic :id routes
  // ============================================================

  @Get(':id')
  @ApiOperation({ summary: 'Xem chi tiáº¿t group task' })
  @ApiParam({ name: 'id', description: 'Task ID (UUID)' })
  async findOne(
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.groupTaskService.findOneGroupTask(id);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Cáº­p nháº­t title/description (leader only)' })
  @ApiParam({ name: 'id', description: 'Task ID (UUID)' })
  async update(
    @Headers('x-user-id') uid: string | undefined,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: { title?: string; description?: string },
  ) {
    return this.groupTaskService.updateGroupTask(this.getUserId(uid), id, dto);
  }

  @Patch(':id/assign')
  @ApiOperation({ summary: 'GÃ¡n task cho staff (leader only)' })
  @ApiParam({ name: 'id', description: 'Task ID (UUID)' })
  async assign(
    @Headers('x-user-id') uid: string | undefined,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: AssignGroupTaskDto,
  ) {
    return this.groupTaskService.assignGroupTask(this.getUserId(uid), id, dto);
  }

  @Patch(':id/status')
  @ApiOperation({ summary: 'Cáº­p nháº­t tráº¡ng thÃ¡i task' })
  @ApiParam({ name: 'id', description: 'Task ID (UUID)' })
  async updateStatus(
    @Headers('x-user-id') uid: string | undefined,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateTaskStatusDto,
  ) {
    return this.groupTaskService.updateGroupTaskStatus(this.getUserId(uid), id, dto);
  }

  @Patch(':id/approve')
  @ApiOperation({ summary: 'PhÃª duyá»‡t hoáº·c tá»« chá»‘i task (leader only)' })
  @ApiParam({ name: 'id', description: 'Task ID (UUID)' })
  async approve(
    @Headers('x-user-id') uid: string | undefined,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: ApproveGroupTaskDto,
  ) {
    return this.groupTaskService.approveGroupTask(this.getUserId(uid), id, dto);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'XÃ³a group task (leader only)' })
  @ApiParam({ name: 'id', description: 'Task ID (UUID)' })
  async remove(
    @Headers('x-user-id') uid: string | undefined,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.groupTaskService.deleteGroupTask(this.getUserId(uid), id);
  }

  // â”€â”€â”€ Import Validation Helpers â”€â”€â”€

  private validateImportFile(file: UploadedFileType | undefined): void {
    if (!file) {
      throw new BadRequestException('File Excel lÃ  báº¯t buá»™c');
    }
    const validMimes = [
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/vnd.ms-excel',
    ];
    if (!validMimes.includes(file.mimetype)) {
      throw new BadRequestException(
        'Chá»‰ cháº¥p nháº­n file Excel (.xlsx hoáº·c .xls)',
      );
    }
    if (file.size > MAX_FILE_SIZE) {
      throw new BadRequestException(
        `File quÃ¡ lá»›n (${(file.size / 1024 / 1024).toFixed(1)}MB). Tá»‘i Ä‘a 5MB.`,
      );
    }
  }

  private validateGroupId(groupId: string | undefined): void {
    if (!groupId) {
      throw new BadRequestException('groupId lÃ  báº¯t buá»™c');
    }
    const uuidRegex =
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    if (!uuidRegex.test(groupId)) {
      throw new BadRequestException('groupId pháº£i lÃ  UUID há»£p lá»‡');
    }
  }
}
