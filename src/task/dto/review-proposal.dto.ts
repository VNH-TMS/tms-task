import { IsNotEmpty, IsString, IsOptional, IsIn, IsUUID } from 'class-validator';

export class ReviewProposalDto {
  @IsNotEmpty()
  @IsUUID()
  reviewedBy: string;

  @IsNotEmpty()
  @IsIn(['approved', 'rejected'])
  decision: string;

  @IsOptional()
  @IsString()
  feedback?: string;
}