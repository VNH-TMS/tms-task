import { IsNotEmpty, IsUUID } from 'class-validator';

export class AddStaffToSubtaskDto {
  @IsNotEmpty()
  @IsUUID()
  userId: string;
}