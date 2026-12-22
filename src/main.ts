import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import { AppModule } from './app.module.js';
import { json, urlencoded } from 'express';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);

  // Increase JSON payload limit for Base64 image uploads (e.g. 10MB)
  app.use(json({ limit: '10mb' }));
  app.use(urlencoded({ extended: true, limit: '10mb' }));

  // ─── CORS ───
  const defaultOrigins = [
    'http://localhost:3000',
    'http://localhost:3001',
    'http://localhost:3002',
    'https://app.clound.io.vn',
    'https://admin.clound.io.vn',
  ];
  const configuredOrigins = (process.env.CORS_ORIGIN ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const corsOrigin = configuredOrigins.length > 0 ? configuredOrigins : defaultOrigins;

  app.enableCors({
    origin: corsOrigin,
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

  // ─── Swagger (non-production only: AUTH-12 / APP-12) ───
  if (process.env.NODE_ENV !== 'production') {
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
  }

  // ─── Start ───
  const port = process.env.PORT || 3010;
  await app.listen(port);
  console.log(`🚀 TMS Task Service running on: http://localhost:${port}`);
}

bootstrap();
