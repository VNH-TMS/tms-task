import { IsNotEmpty, IsString, IsOptional, IsIn, IsUUID, IsDateString, ValidateIf } from 'class-validator';

export class CreateProposalDto {
  @IsNotEmpty()
  @IsUUID()
  groupId!: string;

  @IsOptional()
  @IsUUID()
  proposedBy?: string;

  @IsNotEmpty()
  @IsString()
  title!: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsNotEmpty()
  @IsIn(['subtask', 'individual', 'new_subtask', 'new_individual'])
  proposalType!: string;

  // Target projectId (for subtask proposal) or subtaskId (for individual task proposal)
  @IsOptional()
  @IsUUID()
  parentTaskId?: string;

  @IsOptional()
  @IsUUID()
  targetParentId?: string;

  @ValidateIf((_, value) => value !== null && value !== undefined && value !== '')
  @IsDateString()
  @IsOptional()
  startDate?: string | null;

  @ValidateIf((_, value) => value !== null && value !== undefined && value !== '')
  @IsDateString()
  @IsOptional()
  dueDate?: string | null;
}
