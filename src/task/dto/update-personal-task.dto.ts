import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsOptional, IsString, MaxLength, MinLength, ValidateIf } from 'class-validator';

export class UpdatePersonalTaskDto {
  @ApiPropertyOptional({
    description: 'Tiêu đề task',
    example: 'Hoàn thành báo cáo tuần (cập nhật)',
    minLength: 1,
    maxLength: 255,
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  title?: string;

  @ApiPropertyOptional({
    description: 'Mô tả chi tiết task',
    example: 'Cập nhật nội dung mô tả',
  })
  @IsOptional()
  @IsString()
  description?: string;

  @ApiPropertyOptional({
    description: 'Ngày bắt đầu (ISO 8601 hoặc null để xóa)',
    example: '2026-12-24T00:00:00.000Z',
  })
  @ValidateIf((_, value) => value !== null && value !== undefined && value !== '')
  @IsDateString()
  @IsOptional()
  startDate?: string | null;

  @ApiPropertyOptional({
    description: 'Hạn hoàn thành (ISO 8601 hoặc null để xóa hạn)',
    example: '2026-12-31T17:00:00.000Z',
  })
  @ValidateIf((_, value) => value !== null && value !== undefined && value !== '')
  @IsDateString()
  @IsOptional()
  dueDate?: string | null;
}
