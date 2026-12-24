import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsNotEmpty, IsOptional, IsString, MaxLength, MinLength, ValidateIf } from 'class-validator';

export class CreatePersonalTaskDto {
  @ApiProperty({
    description: 'Tiêu đề task',
    example: 'Hoàn thành báo cáo tuần',
    minLength: 1,
    maxLength: 255,
  })
  @IsString()
  @IsNotEmpty({ message: 'Tiêu đề không được để trống' })
  @MinLength(1)
  @MaxLength(255)
  title!: string;

  @ApiPropertyOptional({
    description: 'Mô tả chi tiết task',
    example: 'Viết báo cáo tổng kết tuần cho team lead',
  })
  @IsOptional()
  @IsString()
  description?: string;

  @ApiPropertyOptional({
    description: 'Ngày bắt đầu thực hiện (ISO 8601)',
    example: '2026-12-24T00:00:00.000Z',
  })
  @ValidateIf((_, value) => value !== null && value !== undefined && value !== '')
  @IsDateString()
  @IsOptional()
  startDate?: string | null;

  @ApiPropertyOptional({
    description: 'Hạn hoàn thành (ISO 8601)',
    example: '2026-12-31T17:00:00.000Z',
  })
  @ValidateIf((_, value) => value !== null && value !== undefined && value !== '')
  @IsDateString()
  @IsOptional()
  dueDate?: string | null;
}
