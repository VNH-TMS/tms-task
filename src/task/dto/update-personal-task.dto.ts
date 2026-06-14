import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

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
}
