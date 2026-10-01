import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';

/**
 * Một dòng dữ liệu task được parse từ file Excel.
 * Dùng cho preview + import thật.
 * 
 * Excel structure (5 columns):
 * A. Tên dự án (bắt buộc) — lookup project trong DB (taskType='group', parentTaskId=null)
 * B. Task chung (optional) — tiêu đề Task chung (Subtask), chỉ điền khi tạo Task chung mới
 * C. Task cá nhân (optional) — tiêu đề Task cá nhân (Individual), chỉ điền khi tạo Task cá nhân
 * D. Staff (bắt buộc nếu cột C có giá trị) — username
 * E. Yêu cầu bằng chứng (optional) — "x" hoặc trống, chỉ áp dụng Task cá nhân
 * 
 * Validate: đúng 1 trong 2 cột B/C có giá trị (không cả 2, không cả 2 trống)
 */
export class BulkImportGroupTaskRowDto {
  @ApiProperty({
    description: 'Số dòng trong file Excel (dùng để báo lỗi rõ ràng)',
    example: 2,
  })
  rowIndex!: number;

  @ApiProperty({
    description: 'Tên dự án (cột A) — bắt buộc, dùng để lookup group',
    example: 'Dự án Website Q3',
    minLength: 1,
    maxLength: 255,
  })
  @IsString()
  @IsNotEmpty({ message: 'Tên dự án không được để trống' })
  @MinLength(1)
  @MaxLength(255)
  projectName!: string;

  @ApiPropertyOptional({
    description: 'Tiêu đề Task chung (cột B) — có giá trị = dòng này tạo Task chung (Subtask)',
    example: 'Thiết kế giao diện',
    minLength: 1,
    maxLength: 255,
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  taskChungTitle?: string;

  @ApiPropertyOptional({
    description: 'Tiêu đề Task cá nhân (cột C) — có giá trị = dòng này tạo Task cá nhân (Individual)',
    example: 'Vẽ wireframe trang chủ',
    minLength: 1,
    maxLength: 255,
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  taskCaNhanTitle?: string;

  @ApiPropertyOptional({
    description:
      'Username staff (cột D) — bắt buộc nếu dòng là Subtask (cột C có giá trị)',
    example: 'quynh',
  })
  @IsOptional()
  @IsString()
  staffUsername?: string;

  @ApiPropertyOptional({
    description:
      'Yêu cầu bằng chứng (cột E) — chỉ áp dụng Subtask. Giá trị "x" = true, trống = false',
    example: false,
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  requiresEvidence?: boolean;
}

/**
 * DTO chính cho bulk import group tasks.
 * 
 * NEW: Không cần truyền groupId từ UI — backend tự lookup group động theo projectName
 * trong từng dòng Excel (cột A).
 */
export class BulkImportGroupTaskDto {
  @ApiProperty({
    description: 'Danh sách task được parse từ file Excel (1–100 dòng)',
    type: [BulkImportGroupTaskRowDto],
  })
  @IsArray()
  @ArrayMinSize(1, { message: 'Cần ít nhất 1 task để import' })
  @ArrayMaxSize(100, { message: 'Tối đa 100 task mỗi lần import' })
  @ValidateNested({ each: true })
  @Type(() => BulkImportGroupTaskRowDto)
  tasks!: BulkImportGroupTaskRowDto[];
}

/**
 * Kết quả lỗi cho 1 dòng trong file Excel.
 */
export class ImportRowError {
  @ApiProperty({ description: 'Số dòng trong file Excel (bắt đầu từ 2)', example: 5 })
  row!: number;

  @ApiProperty({
    description: 'Lý do lỗi',
    example: 'Tiêu đề không được để trống',
  })
  message!: string;
}

/**
 * Preview info for staff needing invitation
 */
export class StaffInvitationPreview {
  @ApiProperty({ description: 'Username of staff needing invitation', example: 'quynh' })
  username!: string;

  @ApiProperty({ description: 'Number of tasks assigned to this staff', example: 3 })
  taskCount!: number;

  @ApiProperty({ description: 'Staff user ID if found in Keycloak', example: 'uuid' })
  userId?: string;

  @ApiProperty({ description: 'Display name if found', example: 'Nguyễn Quỳnh' })
  displayName?: string;
}

/**
 * Enhanced preview for validTasks with hierarchical structure
 */
export class ValidTaskPreview {
  @ApiProperty({ description: 'Row number in Excel file', example: 2 })
  row!: number;

  @ApiProperty({ description: 'Project name', example: 'Dự án Website Q3' })
  projectName!: string;

  @ApiProperty({ description: 'Group ID (UUID)', example: 'ba5d1060-ecc1-4f9c-88a7-e6f3e2eca7a2' })
  groupId!: string;

  @ApiProperty({ description: 'Group name', example: 'Marketing Team' })
  groupName!: string;

  @ApiPropertyOptional({ description: 'Subtask title (Task chung)', example: 'Thiết kế giao diện' })
  taskChungTitle?: string;

  @ApiPropertyOptional({ description: 'Individual task title (Task cá nhân)', example: 'Vẽ wireframe trang chủ' })
  taskCaNhanTitle?: string;

  @ApiPropertyOptional({ description: 'Assigned staff username', example: 'quynh' })
  staffUsername?: string;

  @ApiProperty({ description: 'Requires evidence', example: false })
  requiresEvidence!: boolean;

  @ApiProperty({ description: 'Is staff already a group member', example: true })
  isMember!: boolean;
}

/**
 * Kết quả trả về sau khi import (hoặc preview).
 * NEW: includes invitation tracking for non-member staff
 */
export class BulkImportResultDto {
  @ApiProperty({ description: 'Số task tạo thành công', example: 8 })
  successCount!: number;

  @ApiProperty({ description: 'Số task bị lỗi (bỏ qua)', example: 2 })
  failedCount!: number;

  @ApiProperty({ description: 'Tổng số dòng trong file Excel', example: 10 })
  totalRows!: number;

  @ApiProperty({ description: 'Số task ở trạng thái pending_assignment (chờ staff accept invitation)', example: 3 })
  pendingAssignmentCount?: number;

  @ApiProperty({
    description: 'Chi tiết lỗi từng dòng',
    type: [ImportRowError],
  })
  errors!: ImportRowError[];

  @ApiPropertyOptional({
    description:
      'Danh sách task đã parse thành công với thông tin đầy đủ cho preview UI (chỉ trả về khi preview)',
    type: [ValidTaskPreview],
  })
  @IsOptional()
  validTasks?: ValidTaskPreview[];

  @ApiPropertyOptional({
    description: 'Danh sách staff cần được mời vào group (preview only)',
    type: [StaffInvitationPreview],
  })
  @IsOptional()
  staffNeedingInvitation?: StaffInvitationPreview[];

  @ApiPropertyOptional({
    description: 'Import batch ID (UUID) để tracking các task từ cùng 1 lần import',
    example: 'f47ac10b-58cc-4372-a567-0e02b2c3d479',
  })
  @IsOptional()
  importBatchId?: string;
}
