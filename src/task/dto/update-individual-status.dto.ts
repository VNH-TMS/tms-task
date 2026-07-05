import { IsIn, IsNotEmpty, IsString } from 'class-validator';

export class UpdateIndividualStatusDto {
  @IsNotEmpty()
  @IsString()
  @IsIn(['todo', 'processing'], {
    message: 'Status must be either todo or processing',
  })
  status: string;
}