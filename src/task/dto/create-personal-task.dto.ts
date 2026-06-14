import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsNotEmpty, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class CreatePersonalTaskDto {
  @ApiProperty({
    description: 'Tiêu đề task',
    example: 'Hoàn thành báo cáo tuần',
    minLength: 1,
    maxLength: 255,
  })
  @IsString()
  @IsNotEmpty({ message: 'Tiêu đề không được để trống' })
  @MinLength(1)
  @MaxLength(255)
  title!: string;

  @ApiPropertyOptional({
    description: 'Mô tả chi tiết task',
    example: 'Viết báo cáo tổng kết tuần cho team lead',
  })
  @IsOptional()
  @IsString()
  description?: string;
}
