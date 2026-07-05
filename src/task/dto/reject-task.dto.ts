import { IsNotEmpty, IsString, MinLength } from 'class-validator';

export class RejectTaskDto {
  @IsNotEmpty()
  @IsString()
  @MinLength(5, { message: 'Feedback must be at least 5 characters long' })
  feedback: string;
}