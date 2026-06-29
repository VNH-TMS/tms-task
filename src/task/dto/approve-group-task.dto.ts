import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsNotEmpty, IsOptional, IsString } from 'class-validator';

export enum ApprovalAction {
  APPROVE = 'approve',
  REJECT = 'reject',
}

export class ApproveGroupTaskDto {
  @ApiProperty({
    description: 'Hành động phê duyệt',
    enum: ApprovalAction,
    example: 'approve',
  })
  @IsEnum(ApprovalAction, { message: 'action phải là "approve" hoặc "reject"' })
  @IsNotEmpty()
  action!: ApprovalAction;

  @ApiPropertyOptional({
    description: 'Feedback/lý do (bắt buộc khi reject)',
    example: 'Cần chỉnh sửa phần header',
  })
  @IsOptional()
  @IsString()
  feedback?: string;
}
