import { IsString, IsOptional, IsIn, IsUUID } from 'class-validator';

export class ReviewProposalDto {
  @IsOptional()
  @IsUUID()
  reviewedBy?: string;

  @IsOptional()
  @IsIn(['approved', 'rejected'])
  decision?: string;

  @IsOptional()
  @IsIn(['approved', 'rejected'])
  action?: string;

  @IsOptional()
  @IsString()
  feedback?: string;
}
