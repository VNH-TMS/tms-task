import { IsNotEmpty, IsString, IsOptional, IsIn, IsUUID } from 'class-validator';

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
}
