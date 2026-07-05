import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';

export class CreateGroupTaskDto {
  @ApiProperty({
    description: 'Tiêu đề task',
    example: 'Thiết kế banner quảng cáo',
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
    example: 'Thiết kế 3 mẫu banner cho campaign Q3',
  })
  @IsOptional()
  @IsString()
  description?: string;

  @ApiProperty({
    description: 'Group ID (UUID)',
    example: '550e8400-e29b-41d4-a716-446655440000',
  })
  @IsUUID('4', { message: 'groupId phải là UUID hợp lệ' })
  @IsNotEmpty()
  groupId!: string;

  @ApiPropertyOptional({
    description: 'User ID để gán task (UUID). Bỏ trống = chưa gán',
    example: '550e8400-e29b-41d4-a716-446655440001',
  })
  @IsOptional()
  @IsUUID('4', { message: 'assignedTo phải là UUID hợp lệ' })
  assignedTo?: string;

  @ApiPropertyOptional({
    description: 'Yêu cầu bằng chứng (hình ảnh/file) khi hoàn thành task',
    example: false,
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  requiresEvidence?: boolean;
}
