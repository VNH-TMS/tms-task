import { IsString, IsOptional, IsBoolean, IsDateString, ValidateIf } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class CreateIndividualTaskDto {
  @ApiProperty({
    description: 'Individual task title',
    example: 'Lấy thông tin khách hàng',
  })
  @IsString()
  title!: string;

  @ApiPropertyOptional({
    description: 'Detailed description',
    example: 'Liên hệ khách hàng qua email/phone để thu thập requirements',
  })
  @IsString()
  @IsOptional()
  description?: string;

  @ApiProperty({
    description: 'Parent Subtask ID',
    example: '550e8400-e29b-41d4-a716-446655440000',
  })
  @IsString()
  subtaskId!: string;

  @ApiPropertyOptional({
    description: 'Staff user ID to assign this task to',
    example: '660e8400-e29b-41d4-a716-446655440000',
  })
  @IsString()
  @IsOptional()
  assignedTo?: string;

  @ApiPropertyOptional({
    description: 'Whether this task requires evidence (images/files) before completion',
    default: false,
  })
  @IsBoolean()
  @IsOptional()
  requiresEvidence?: boolean;

  @ApiPropertyOptional({
    description: 'Start date (ISO 8601)',
  })
  @ValidateIf((_, value) => value !== null && value !== undefined && value !== '')
  @IsDateString()
  @IsOptional()
  startDate?: string | null;

  @ApiPropertyOptional({
    description: 'Due date (ISO 8601)',
  })
  @ValidateIf((_, value) => value !== null && value !== undefined && value !== '')
  @IsDateString()
  @IsOptional()
  dueDate?: string | null;
}
