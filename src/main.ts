import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import { AppModule } from './app.module.js';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);

  // ─── CORS ───
  // Local dev: cho phép từ mọi origin
  // Production: sẽ giới hạn theo domain
  app.enableCors({
    origin: process.env.CORS_ORIGIN || '*',
    methods: 'GET,HEAD,PUT,PATCH,POST,DELETE',
    credentials: true,
  });

  // ─── Validation ───
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,           // Bỏ field không khai báo trong DTO
      forbidNonWhitelisted: true, // Lỗi nếu gửi field lạ
      transform: true,           // Tự cast types
    }),
  );

  // ─── Swagger ───
  const config = new DocumentBuilder()
    .setTitle('TMS Task Service')
    .setDescription(
      'API quản lý tasks — Personal Tasks, Group Tasks, Approval Workflow.\n\n' +
      '**Lưu ý:** Sử dụng header `x-user-id` để giả lập user (sẽ thay bằng JWT Keycloak sau).',
    )
    .setVersion('1.0')
    .addApiKey(
      { type: 'apiKey', name: 'x-user-id', in: 'header' },
      'x-user-id',
    )
    .build();

  const document = SwaggerModule.createDocument(app, config);
  SwaggerModule.setup('api', app, document);

  // ─── Start ───
  const port = process.env.PORT || 3010;
  await app.listen(port);
  console.log(`🚀 TMS Task Service running on: http://localhost:${port}`);
  console.log(`📖 Swagger API docs: http://localhost:${port}/api`);
}

bootstrap();
