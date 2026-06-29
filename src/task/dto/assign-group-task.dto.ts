import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsUUID } from 'class-validator';

export class AssignGroupTaskDto {
  @ApiProperty({
    description: 'User ID để gán task (UUID)',
    example: '550e8400-e29b-41d4-a716-446655440001',
  })
  @IsUUID('4', { message: 'assignedTo phải là UUID hợp lệ' })
  @IsNotEmpty()
  assignedTo!: string;
}
