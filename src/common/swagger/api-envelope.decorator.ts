import {
  applyDecorators,
  HttpStatus,
  SetMetadata,
  type Type,
} from '@nestjs/common';
import {
  ApiExtraModels,
  ApiHeader,
  ApiResponse,
  type ApiResponseOptions,
  getSchemaPath,
} from '@nestjs/swagger';
import { ErrorCode } from '@common/exceptions/error-code.enum.js';
import {
  ApiErrorResponseDto,
  ApiResponseEnvelopeDto,
  CursorPaginationMetaDto,
  OffsetPaginationMetaDto,
} from './swagger-response.dto.js';

export type ResponseHeadersMap = NonNullable<ApiResponseOptions['headers']>;

export const REQUEST_ID_RESPONSE_HEADER: ResponseHeadersMap = {
  'X-Request-Id': {
    description: 'Server-generated UUIDv4 request correlation identifier.',
    schema: {
      type: 'string',
      format: 'uuid',
      example: '550e8400-e29b-41d4-a716-446655440000',
    },
  },
};

export const RETRY_AFTER_RESPONSE_HEADER: ResponseHeadersMap = {
  ...REQUEST_ID_RESPONSE_HEADER,
  'Retry-After': {
    description:
      'Seconds to wait before retrying when an OTP, TOTP, or recovery-code cooldown/lockout window is active.',
    schema: {
      type: 'integer',
      minimum: 1,
      example: 60,
    },
  },
};

export interface WrappedResponseOptions {
  status?: number;
  description: string;
  model: Type<unknown>;
  isArray?: boolean;
  messageExample?: string;
  pathExample?: string;
  headers?: ResponseHeadersMap;
}

export function ApiWrappedResponse(options: WrappedResponseOptions) {
  const {
    status = HttpStatus.OK,
    description,
    model,
    isArray = false,
    messageExample = 'Operation completed successfully.',
    pathExample,
    headers,
  } = options;

  return applyDecorators(
    ApiExtraModels(ApiResponseEnvelopeDto, model),
    ApiResponse({
      status,
      description,
      headers: { ...REQUEST_ID_RESPONSE_HEADER, ...headers },
      schema: {
        allOf: [
          { $ref: getSchemaPath(ApiResponseEnvelopeDto) },
          {
            type: 'object',
            required: ['data'],
            properties: {
              statusCode: { type: 'integer', example: status },
              message: { type: 'string', example: messageExample },
              data: isArray
                ? { type: 'array', items: { $ref: getSchemaPath(model) } }
                : { $ref: getSchemaPath(model) },
              ...(pathExample
                ? { path: { type: 'string', example: pathExample } }
                : {}),
            },
          },
        ],
      },
    }),
  );
}

export interface WrappedNullResponseOptions {
  status?: number;
  description: string;
  messageExample: string;
  pathExample?: string;
  headers?: ResponseHeadersMap;
}

export function ApiWrappedNullResponse(options: WrappedNullResponseOptions) {
  const {
    status = HttpStatus.OK,
    description,
    messageExample,
    pathExample,
    headers,
  } = options;

  return applyDecorators(
    ApiExtraModels(ApiResponseEnvelopeDto),
    ApiResponse({
      status,
      description,
      headers: { ...REQUEST_ID_RESPONSE_HEADER, ...headers },
      schema: {
        allOf: [
          { $ref: getSchemaPath(ApiResponseEnvelopeDto) },
          {
            type: 'object',
            required: ['data'],
            properties: {
              statusCode: { type: 'integer', example: status },
              message: { type: 'string', example: messageExample },
              data: {
                type: 'object',
                nullable: true,
                example: null,
                description:
                  'Always `null` when the handler completes with no return payload.',
              },
              ...(pathExample
                ? { path: { type: 'string', example: pathExample } }
                : {}),
            },
          },
        ],
      },
    }),
  );
}

export interface WrappedUnionResponseOptions {
  status?: number;
  description: string;
  models: Type<unknown>[];
  messageExample?: string;
  pathExample?: string;
  headers?: ResponseHeadersMap;
}

export function ApiWrappedUnionResponse(options: WrappedUnionResponseOptions) {
  const {
    status = HttpStatus.OK,
    description,
    models,
    messageExample = 'Login completed successfully.',
    pathExample,
    headers,
  } = options;

  return applyDecorators(
    ApiExtraModels(ApiResponseEnvelopeDto, ...models),
    ApiResponse({
      status,
      description,
      headers: { ...REQUEST_ID_RESPONSE_HEADER, ...headers },
      schema: {
        allOf: [
          { $ref: getSchemaPath(ApiResponseEnvelopeDto) },
          {
            type: 'object',
            required: ['data'],
            properties: {
              statusCode: { type: 'integer', example: status },
              message: { type: 'string', example: messageExample },
              data: {
                oneOf: models.map((model) => ({ $ref: getSchemaPath(model) })),
              },
              ...(pathExample
                ? { path: { type: 'string', example: pathExample } }
                : {}),
            },
          },
        ],
      },
    }),
  );
}

export interface PaginatedResponseOptions {
  type: 'offset' | 'cursor';
  status?: number;
  description?: string;
  messageExample?: string;
  pathExample?: string;
}

export function ApiPaginatedResponse(
  model: Type<unknown>,
  options: PaginatedResponseOptions,
) {
  const {
    type,
    status = HttpStatus.OK,
    description = 'Paginated items retrieved successfully.',
    messageExample = 'Items retrieved successfully.',
    pathExample,
  } = options;

  const metaDto =
    type === 'offset' ? OffsetPaginationMetaDto : CursorPaginationMetaDto;

  return applyDecorators(
    ApiExtraModels(ApiResponseEnvelopeDto, metaDto, model),
    ApiResponse({
      status,
      description,
      headers: REQUEST_ID_RESPONSE_HEADER,
      schema: {
        allOf: [
          { $ref: getSchemaPath(ApiResponseEnvelopeDto) },
          {
            type: 'object',
            required: ['data', 'meta'],
            properties: {
              statusCode: { type: 'integer', example: status },
              message: { type: 'string', example: messageExample },
              data: {
                type: 'array',
                items: { $ref: getSchemaPath(model) },
              },
              meta: { $ref: getSchemaPath(metaDto) },
              ...(pathExample
                ? { path: { type: 'string', example: pathExample } }
                : {}),
            },
          },
        ],
      },
    }),
  );
}

export interface StandardErrorResponseOptions {
  status: number;
  description: string;
  errorCode: ErrorCode | ErrorCode[];
  messageExample: string;
  pathExample?: string;
  includeValidationIssues?: boolean;
  headers?: ResponseHeadersMap;
}

export function ApiStandardErrorResponse(
  options: StandardErrorResponseOptions,
) {
  const {
    status,
    description,
    errorCode,
    messageExample,
    pathExample,
    includeValidationIssues = false,
    headers,
  } = options;

  const codes = Array.isArray(errorCode) ? errorCode : [errorCode];

  return applyDecorators(
    ApiExtraModels(ApiErrorResponseDto),
    ApiResponse({
      status,
      description,
      headers: { ...REQUEST_ID_RESPONSE_HEADER, ...headers },
      schema: {
        allOf: [
          { $ref: getSchemaPath(ApiErrorResponseDto) },
          {
            type: 'object',
            properties: {
              statusCode: { type: 'integer', example: status },
              errorCode: {
                type: 'string',
                enum: codes,
                example: codes[0],
              },
              message: { type: 'string', example: messageExample },
              ...(includeValidationIssues
                ? {
                    issues: {
                      type: 'array',
                      items: {
                        type: 'object',
                        required: ['field', 'message'],
                        properties: {
                          field: { type: 'string', example: 'email' },
                          message: {
                            type: 'string',
                            example: 'Invalid email address.',
                          },
                        },
                      },
                    },
                  }
                : {}),
              ...(pathExample
                ? { path: { type: 'string', example: pathExample } }
                : {}),
            },
          },
        ],
      },
    }),
  );
}

export const REQUIRE_ORIGIN_CSRF_KEY = 'require_origin_csrf';

export function RequireOriginCsrf(required = true) {
  return SetMetadata(REQUIRE_ORIGIN_CSRF_KEY, required);
}

export function ApiOriginCsrfHeader(required = false) {
  return applyDecorators(
    ApiHeader({
      name: 'Origin',
      required,
      description: required
        ? 'Required by `CookieCsrfGuard` because this mutation sets or consumes an authentication cookie. Must match `APP_URL` or an entry in `CORS_ORIGINS` (browsers send this automatically on CORS/same-origin `fetch`/`POST`; non-browser clients must pass it explicitly).'
        : 'Enforced by `CookieCsrfGuard` whenever any auth cookie (`__Secure-iam_rt`/`iam_rt`, `__Host-signup_token`, `oauth_tx`, `oauth_handoff`) accompanies an unsafe (`POST`/`PATCH`/`DELETE`) request. Must match `APP_URL` or `CORS_ORIGINS` when cookies are present.',
      schema: {
        type: 'string',
        format: 'uri',
        example: 'http://localhost:3000',
      },
    }),
    RequireOriginCsrf(required),
  );
}
