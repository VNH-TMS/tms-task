import { IsString, IsOptional, IsBoolean, IsInt, Min, IsDateString, ValidateIf } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class CreateSubtaskDto {
  @ApiProperty({
    description: 'Subtask title (phase/milestone name)',
    example: 'Thu thập yêu cầu',
  })
  @IsString()
  title!: string;

  @ApiPropertyOptional({
    description: 'Detailed description of this phase',
    example: 'Thu thập thông tin từ khách hàng, phân tích yêu cầu',
  })
  @IsString()
  @IsOptional()
  description?: string;

  @ApiProperty({
    description: 'Parent Group Task ID',
    example: '550e8400-e29b-41d4-a716-446655440000',
  })
  @IsString()
  groupTaskId!: string;

  @ApiPropertyOptional({
    description: 'Whether individual tasks in this subtask require evidence',
    default: false,
  })
  @IsBoolean()
  @IsOptional()
  requiresEvidence?: boolean;

  @ApiPropertyOptional({
    description: 'Display order index',
    example: 1,
  })
  @IsInt()
  @Min(0)
  @IsOptional()
  orderIndex?: number;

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
