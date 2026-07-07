import { IsNotEmpty, IsString, IsOptional, IsIn, IsUUID } from 'class-validator';

export class CreateProposalDto {
  @IsNotEmpty()
  @IsUUID()
  groupId: string;

  @IsNotEmpty()
  @IsUUID()
  proposedBy: string;

  @IsNotEmpty()
  @IsString()
  title: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsNotEmpty()
  @IsIn(['subtask', 'individual'])
  proposalType: string;

  // Optional: parent task id for individual task proposals
  @IsOptional()
  @IsUUID()
  parentTaskId?: string;
}