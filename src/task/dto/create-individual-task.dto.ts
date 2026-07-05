import { IsString, IsOptional, IsBoolean } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/**
 * DTO for creating an Individual Task (Level 3: Specific Work)
 * Individual Task is a child of Subtask, assigned to a specific staff member
 * Requires approval from group owner when completed
 */
export class CreateIndividualTaskDto {
  @ApiProperty({
    description: 'Individual task title',
    example: 'Lấy thông tin khách hàng',
  })
  @IsString()
  title: string;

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
  subtaskId: string;

  @ApiProperty({
    description: 'Staff user ID to assign this task to',
    example: '660e8400-e29b-41d4-a716-446655440000',
  })
  @IsString()
  assignedTo: string;

  @ApiPropertyOptional({
    description: 'Whether this task requires evidence (images/files) before completion',
    default: false,
  })
  @IsBoolean()
  @IsOptional()
  requiresEvidence?: boolean;
}