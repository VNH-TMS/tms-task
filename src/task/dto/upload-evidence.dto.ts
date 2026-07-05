import { IsString, IsOptional } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/**
 * DTO for uploading evidence/proof for task completion
 * Used when staff completes a task that requires evidence
 */
export class UploadEvidenceDto {
  @ApiProperty({
    description: 'Task ID to upload evidence for',
    example: '550e8400-e29b-41d4-a716-446655440000',
  })
  @IsString()
  taskId: string;

  @ApiProperty({
    description: 'Evidence URL or file path (after upload to storage)',
    example: 'https://storage.example.com/evidence/task-123-proof.jpg',
  })
  @IsString()
  evidenceUrl: string;

  @ApiPropertyOptional({
    description: 'Optional notes about the evidence',
    example: 'Screenshot of completed work, customer approval email attached',
  })
  @IsString()
  @IsOptional()
  notes?: string;
}