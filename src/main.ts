import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import helmet from 'helmet';
import compression from 'compression';
import * as express from 'express';
import { AppModule } from './app.module';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';
import { AppLoggerService } from './common/logger/logger.service';
import { ErrorTrackingService } from './error-tracking/error-tracking.service';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import * as fs from 'fs';
import * as path from 'path';

async function bootstrap() {
  // Create logs directory if it doesn't exist
  const logsDir = path.join(process.cwd(), 'logs');
  if (!fs.existsSync(logsDir)) {
    fs.mkdirSync(logsDir, { recursive: true });
  }

  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bodyParser: false, // Disable default body parser to configure custom limits
  });

  // Render / Cloudflare gibi ters vekillerin arkasında gerçek istemci IP'sini al
  app.set('trust proxy', 1);

  // Uploads klasörünü statik olarak sun (MIME sniffing'e karşı nosniff başlığı ile)
  app.useStaticAssets(path.join(process.cwd(), 'uploads'), {
    prefix: '/uploads/',
    setHeaders: (res) => {
      res.setHeader('X-Content-Type-Options', 'nosniff');
    },
  });

  const configService = app.get(ConfigService);
  const logger = app.get(AppLoggerService);
  const errorTrackingService = app.get(ErrorTrackingService);

  // Configure body parser with increased limits (must be done before other middleware)
  app.use(express.json({ limit: '50mb' }));
  app.use(express.urlencoded({ limit: '50mb', extended: true }));

  // Use Winston logger and DB error tracker for exception filter
  app.useGlobalFilters(new AllExceptionsFilter(logger, errorTrackingService));

  // Güvenlik Headers - Helmet (Swagger UI uyumlu)
  app.use(helmet({
    crossOriginEmbedderPolicy: false,
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        scriptSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'https:'],
        mediaSrc: ["'self'", 'https:', 'data:', 'blob:'],
      },
    },
  }));

  // Compression
  app.use(compression());

  // CORS Configuration
  const isProd = configService.get<string>('NODE_ENV') === 'production';
  const defaultOrigins = [
    'http://localhost:3000',
    'http://localhost:19006',
    'http://localhost:8081',
    'http://10.0.2.2:3000',
    'https://civarimda.onrender.com',
    'https://civarimda.com.tr',
    'https://www.civarimda.com.tr',
    'https://admin.civarimda.com.tr',
  ];
  const configuredOrigins = configService.get<string>('CORS_ORIGIN', '')
    ? configService
        .get<string>('CORS_ORIGIN', '')
        .split(',')
        .map((o) => o.trim())
        .filter(Boolean)
    : [];
  const hasWildcard = configuredOrigins.includes('*');
  if (isProd && hasWildcard) {
    logger.warn(
      '⚠️ Production ortamında CORS_ORIGIN="*" güvenlik nedeniyle yok sayıldı. Yalnızca açıkça izin verilen alan adları kabul edilecek.',
      'Bootstrap',
    );
  }
  const allowedOrigins = Array.from(
    new Set([...defaultOrigins, ...configuredOrigins.filter((o) => o !== '*')]),
  );

  app.enableCors({
    origin: (origin, callback) => {
      // 1. Mobil uygulamalar (React Native / Android / iOS) Origin header'ı göndermediğinde izin ver
      if (!origin) {
        return callback(null, true);
      }

      // 2. Yalnızca development ortamında localhost/127.0.0.1 tüm portlarına izin ver
      if (!isProd && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) {
        return callback(null, true);
      }

      // 3. Yalnızca açıkça izinli web alan adlarına izin ver (production'da '*' asla yansıtılmaz)
      if ((!isProd && hasWildcard) || allowedOrigins.includes(origin)) {
        return callback(null, true);
      }

      // 4. Yabancı web sitelerinden gelen tarayıcı isteklerini reddet
      return callback(null, false);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS', 'HEAD'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'Accept', 'Origin'],
  });

  // Request Size Limits (additional check, body parser handles the actual limit)
  app.use((req, res, next) => {
    if (req.headers['content-length'] && parseInt(req.headers['content-length']) > 50 * 1024 * 1024) {
      return res.status(413).json({ message: 'Request entity too large' });
    }
    next();
  });

  // Global Validation Pipe
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
      transformOptions: {
        enableImplicitConversion: true,
      },
    }),
  );

  // Swagger Canlı API Dokümantasyonu (/api/docs) - Production ortamında varsayılan olarak kapalı
  const enableSwagger = configService.get<string>('ENABLE_SWAGGER') === 'true';
  if (!isProd || enableSwagger) {
    const swaggerConfig = new DocumentBuilder()
      .setTitle('Civarımda API Dokümantasyonu')
      .setDescription('Civarımda Platformu REST API Canlı Dokümantasyonu ve Test Arayüzü')
      .setVersion('1.0.3')
      .addBearerAuth()
      .build();
    const swaggerDocument = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('api/docs', app, swaggerDocument);
  }

  // Tek Giriş Kapısı: API rotaları /api öneki altındadır; QR yönlendirme ve Deep Link doğrulama uçları kök domainden sunulur
  app.setGlobalPrefix('api', {
    exclude: [
      '/',
      'r/:code',
      'r/:code/poster',
      '.well-known/assetlinks.json',
      '.well-known/apple-app-site-association',
    ],
  });

  const port = configService.get<number>('PORT', 3000);
  await app.listen(port);

  logger.log(`🚀 Backend is running on: http://localhost:${port}/api`, 'Bootstrap');
  logger.log(`🔒 Security features enabled: Helmet, CORS, Rate Limiting, Validation, Winston Logging`, 'Bootstrap');
}
bootstrap();
