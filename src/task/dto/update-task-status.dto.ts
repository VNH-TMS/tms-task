import { ApiProperty } from '@nestjs/swagger';
import { IsEnum, IsNotEmpty } from 'class-validator';

export enum ExecutionStatus {
  TODO = 'todo',
  PROCESSING = 'processing',
  DONE = 'done',
}

export class UpdateTaskStatusDto {
  @ApiProperty({
    description: 'Trạng thái mới của task',
    enum: ExecutionStatus,
    example: ExecutionStatus.PROCESSING,
  })
  @IsNotEmpty({ message: 'Trạng thái không được để trống' })
  @IsEnum(ExecutionStatus, {
    message: 'Trạng thái phải là: todo, processing, hoặc done',
  })
  executionStatus!: ExecutionStatus;
}
