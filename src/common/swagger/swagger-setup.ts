import type { INestApplication } from '@nestjs/common';
import {
  DocumentBuilder,
  type OpenAPIObject,
  SwaggerModule,
} from '@nestjs/swagger';
import type { FastifyInstance } from 'fastify';
import { API_PREFIX } from '@common/constants/api.constants.js';
import {
  OAUTH_HANDOFF_COOKIE_PATH,
  OAUTH_HANDOFF_SECURE_COOKIE_NAME,
  OAUTH_TX_COOKIE_PATH,
  OAUTH_TX_SECURE_COOKIE_NAME,
  REFRESH_COOKIE_PATH,
  SIGNUP_TOKEN_COOKIE_NAME,
} from '@infrastructure/cookies/cookie.constants.js';
import {
  AcceptedOperationResponseDto,
  ApiErrorResponseDto,
  ApiResponseEnvelopeDto,
  CursorPaginationMetaDto,
  OffsetPaginationMetaDto,
  ValidationErrorIssueDto,
} from './swagger-response.dto.js';
import {
  SWAGGER_BEARER_AUTH,
  SWAGGER_JSON_PATH,
  SWAGGER_OAUTH_HANDOFF_COOKIE_AUTH,
  SWAGGER_OAUTH_TX_COOKIE_AUTH,
  SWAGGER_REFRESH_COOKIE_AUTH,
  SWAGGER_SIGNUP_COOKIE_AUTH,
  SWAGGER_TAGS,
  SWAGGER_UI_PATH,
  SWAGGER_YAML_PATH,
} from './swagger.constants.js';

export interface SwaggerSetupOptions {
  appName?: string;
  appUrl?: string;
  refreshCookieName?: string;
}

const SWAGGER_CSP_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "frame-ancestors 'none'",
].join('; ');

function buildApiDescription(refreshCookieName: string): string {
  return [
    'Production-grade **Identity & Access Management (IAM)** REST API built with NestJS 12 and Fastify v5.',
    '',
    '### Base Path & Versioning',
    `- All endpoints are versioned under \`/${API_PREFIX}\` (for example, \`POST /${API_PREFIX}/auth/login\`).`,
    '- Successful JSON responses (`200`, `201`, `202`) are wrapped in `ApiResponseEnvelopeDto` (`{ success: true, statusCode, message, data, meta?, timestamp, path, requestId }`).',
    '- `204 No Content` endpoints return an empty body.',
    '- Browser redirect endpoints (`GET /auth/oauth/:provider/authorize`, `GET /auth/oauth/:provider/callback`) bypass envelope wrapping and return `302 Found`.',
    '- All error responses (`4xx` / `5xx`) use `ApiErrorResponseDto` (`{ success: false, statusCode, errorCode, message, issues?, timestamp, path, requestId }`). Branch client logic on `errorCode`.',
    '',
    '### Authentication & Cookie Security Model',
    '- **Access Token (`bearer`)**: Short-lived RS256 JWT (`600`s / 10 minutes) sent via `Authorization: Bearer <accessToken>`. Verified against active session JTI state in Redis.',
    `- **Refresh Token Cookie (\`${SWAGGER_REFRESH_COOKIE_AUTH}\`)**: HttpOnly opaque rotation token stored in cookie \`${refreshCookieName}\` (\`__Secure-iam_rt\` when \`COOKIE_SECURE=true\`, \`iam_rt\` when \`false\`, \`Path=${REFRESH_COOKIE_PATH}\`). Rotated on \`POST /${API_PREFIX}/auth/refresh\`; reuse outside the grace window revokes the session.`,
    `- **Signup Verification Cookie (\`${SWAGGER_SIGNUP_COOKIE_AUTH}\`)**: HttpOnly cookie \`${SIGNUP_TOKEN_COOKIE_NAME}\` (\`Secure; SameSite=Strict; Path=/; Max-Age=900\`) issued by \`POST /${API_PREFIX}/auth/signup/verify\` and consumed by \`POST /${API_PREFIX}/auth/signup/complete\` (bound to client \`User-Agent\`).`,
    `- **OAuth Transaction & Handoff Cookies (\`${SWAGGER_OAUTH_TX_COOKIE_AUTH}\`, \`${SWAGGER_OAUTH_HANDOFF_COOKIE_AUTH}\`)**: Short-lived HttpOnly browser-binding cookies scoped to \`${OAUTH_TX_COOKIE_PATH}\` and \`${OAUTH_HANDOFF_COOKIE_PATH}\`.`,
    '',
    '### Origin-Based CSRF Enforcement (`CookieCsrfGuard`)',
    '- Every unsafe request (`POST`, `PATCH`, `PUT`, `DELETE`) that **sends** an authentication cookie or **sets** an authentication cookie **must** include an `Origin` header matching `APP_URL` or `CORS_ORIGINS`. Missing or disallowed origins fail closed with `403 Forbidden` (`errorCode: "AUTH_ORIGIN_REQUIRED"`).',
    '',
    '### Localization & Correlation Headers',
    '- **`Accept-Language`**: Supports `en` (default) and `ar` for localized `message` and validation `issues[].message` strings.',
    '- **`X-Device-Id`**: Optional client device identifier (`8–128` URL-safe characters `A-Za-z0-9_-`) used for session device tracking and guest rate-limit fingerprinting.',
    '- **`X-Request-Id`**: Returned on every response (server-generated UUIDv4; client-supplied values are not trusted as authoritative).',
  ].join('\n');
}

export function createOpenApiDocument(
  app: INestApplication,
  options: SwaggerSetupOptions = {},
): OpenAPIObject {
  const appName = options.appName?.trim() || 'Nest Auth Starter';
  const refreshCookieName = options.refreshCookieName || '__Secure-iam_rt';

  const builder = new DocumentBuilder()
    .setTitle(`${appName} API`)
    .setDescription(buildApiDescription(refreshCookieName))
    .setVersion('1.0.0')
    .addBearerAuth(
      {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        description:
          'RS256 access token (`600`s TTL) returned by login, 2FA verification, signup completion, OAuth exchange, or token refresh. Validated against live Redis session JTI state.',
      },
      SWAGGER_BEARER_AUTH,
    )
    .addCookieAuth(
      refreshCookieName,
      {
        type: 'apiKey',
        in: 'cookie',
        description: `HttpOnly refresh token cookie (\`${refreshCookieName}\`, configurable via \`COOKIE_NAME\`; defaults to \`__Secure-iam_rt\` when \`COOKIE_SECURE=true\` or \`iam_rt\` when \`false\`). Required by \`POST /${API_PREFIX}/auth/refresh\`.`,
      },
      SWAGGER_REFRESH_COOKIE_AUTH,
    )
    .addCookieAuth(
      SIGNUP_TOKEN_COOKIE_NAME,
      {
        type: 'apiKey',
        in: 'cookie',
        description: `HttpOnly signup verification cookie (\`${SIGNUP_TOKEN_COOKIE_NAME}\`, \`Secure; SameSite=Strict; Max-Age=900\`) set by \`POST /${API_PREFIX}/auth/signup/verify\` and required by \`POST /${API_PREFIX}/auth/signup/complete\`.`,
      },
      SWAGGER_SIGNUP_COOKIE_AUTH,
    )
    .addCookieAuth(
      OAUTH_TX_SECURE_COOKIE_NAME,
      {
        type: 'apiKey',
        in: 'cookie',
        description: `HttpOnly OAuth PKCE/state browser-binding cookie (\`__Secure-oauth_tx\` when secure, \`oauth_tx\` when insecure; \`Path=${OAUTH_TX_COOKIE_PATH}\`). Set during OAuth authorize / link start and verified on OAuth callback.`,
      },
      SWAGGER_OAUTH_TX_COOKIE_AUTH,
    )
    .addCookieAuth(
      OAUTH_HANDOFF_SECURE_COOKIE_NAME,
      {
        type: 'apiKey',
        in: 'cookie',
        description: `HttpOnly OAuth single-use handoff binding cookie (\`__Secure-oauth_handoff\` when secure, \`oauth_handoff\` when insecure; \`Path=${OAUTH_HANDOFF_COOKIE_PATH}\`). Required alongside body \`code\` on \`POST /${API_PREFIX}/auth/oauth/exchange\`.`,
      },
      SWAGGER_OAUTH_HANDOFF_COOKIE_AUTH,
    )
    .addTag(
      SWAGGER_TAGS.AUTH,
      'Password login, TOTP & recovery-code 2FA challenges, session token refresh & logout, email-OTP signup, password reset/change, and Google OAuth 2.0 / OIDC.',
    )
    .addTag(
      SWAGGER_TAGS.USERS,
      'Authenticated user profile management, account soft-deletion, verified email change, TOTP 2FA enrollment & recovery codes, and OAuth account linking/unlinking.',
    )
    .addTag(
      SWAGGER_TAGS.SESSIONS,
      'Active device session listing and single or bulk session revocation for the authenticated user.',
    )
    .addTag(
      SWAGGER_TAGS.ADMIN_AUTH_AUDIT,
      'Administrative inspection (`admin`, `super_admin`) and targeted deletion (`super_admin`) of authentication security audit logs.',
    )
    .addTag(
      SWAGGER_TAGS.HEALTH,
      'Unauthenticated liveness, PostgreSQL/Redis readiness, and BullMQ background queue health probes.',
    );

  if (options.appUrl) {
    builder.addServer(options.appUrl, 'Configured application server');
  }

  const config = builder.build();

  return SwaggerModule.createDocument(app, config, {
    extraModels: [
      ApiResponseEnvelopeDto,
      OffsetPaginationMetaDto,
      CursorPaginationMetaDto,
      ValidationErrorIssueDto,
      ApiErrorResponseDto,
      AcceptedOperationResponseDto,
    ],
  });
}

export function installSwaggerUiCspHook(fastify: FastifyInstance): void {
  const docsPrefix = `/${API_PREFIX}/${SWAGGER_UI_PATH}`;
  fastify.addHook('onSend', (request, reply, payload, done) => {
    const pathname = request.url.split('?', 1)[0];
    if (pathname === docsPrefix || pathname.startsWith(`${docsPrefix}/`)) {
      reply.header('Content-Security-Policy', SWAGGER_CSP_POLICY);
    }
    done(null, payload);
  });
}

export function setupSwagger(
  app: INestApplication,
  options: SwaggerSetupOptions = {},
): OpenAPIObject {
  const httpAdapter = app.getHttpAdapter();
  if (httpAdapter?.getType() === 'fastify') {
    const fastify = httpAdapter.getInstance() as FastifyInstance;
    installSwaggerUiCspHook(fastify);
  }

  const document = createOpenApiDocument(app, options);
  const appName = options.appName?.trim() || 'Nest Auth Starter';

  SwaggerModule.setup(SWAGGER_UI_PATH, app, document, {
    useGlobalPrefix: true,
    jsonDocumentUrl: SWAGGER_JSON_PATH,
    yamlDocumentUrl: SWAGGER_YAML_PATH,
    customSiteTitle: `${appName} — API Docs`,
    swaggerOptions: {
      persistAuthorization: true,
      displayRequestDuration: true,
      filter: true,
    },
  });

  return document;
}
