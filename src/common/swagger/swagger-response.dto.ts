import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ErrorCode } from '@common/exceptions/error-code.enum.js';

export class OffsetPaginationMetaDto {
  @ApiProperty({
    description: 'Pagination strategy discriminator.',
    type: String,
    enum: ['offset'],
    example: 'offset',
  })
  paginationType!: 'offset';

  @ApiProperty({
    description: '1-based current page number.',
    type: Number,
    minimum: 1,
    example: 1,
  })
  page!: number;

  @ApiProperty({
    description: 'Maximum number of items returned per page.',
    type: Number,
    minimum: 1,
    example: 20,
  })
  limit!: number;

  @ApiProperty({
    description: 'Total number of matching items across all pages.',
    type: Number,
    minimum: 0,
    example: 100,
  })
  totalItems!: number;

  @ApiProperty({
    description: 'Total number of available pages (0 when totalItems is 0).',
    type: Number,
    minimum: 0,
    example: 5,
  })
  totalPages!: number;

  @ApiProperty({
    description: 'Whether a subsequent page exists (`page < totalPages`).',
    type: Boolean,
    example: true,
  })
  hasNextPage!: boolean;

  @ApiProperty({
    description: 'Whether a preceding page exists (`page > 1 && totalPages > 0`).',
    type: Boolean,
    example: false,
  })
  hasPreviousPage!: boolean;
}

export class CursorPaginationMetaDto {
  @ApiProperty({
    description: 'Pagination strategy discriminator.',
    type: String,
    enum: ['cursor'],
    example: 'cursor',
  })
  paginationType!: 'cursor';

  @ApiProperty({
    description: 'Maximum number of items requested per page.',
    type: Number,
    minimum: 1,
    example: 20,
  })
  limit!: number;

  @ApiProperty({
    description: 'Opaque cursor for fetching the next page, or `null` if at the end.',
    type: String,
    nullable: true,
    example: null,
  })
  nextCursor!: string | null;

  @ApiProperty({
    description: 'Opaque cursor for fetching the previous page, or `null` if at the start.',
    type: String,
    nullable: true,
    example: null,
  })
  previousCursor!: string | null;

  @ApiProperty({
    description: 'Whether a subsequent page exists.',
    type: Boolean,
    example: true,
  })
  hasNextPage!: boolean;

  @ApiProperty({
    description: 'Whether a preceding page exists.',
    type: Boolean,
    example: false,
  })
  hasPreviousPage!: boolean;
}

export class ApiResponseEnvelopeDto {
  @ApiProperty({
    description: 'Always `true` for successful HTTP responses wrapped by `ResponseInterceptor`.',
    type: Boolean,
    enum: [true],
    example: true,
  })
  success!: true;

  @ApiProperty({
    description: 'HTTP status code mirrored in the JSON envelope.',
    type: Number,
    example: 200,
  })
  statusCode!: number;

  @ApiProperty({
    description:
      'Localized human-readable status message (`en` or `ar` resolved from the `Accept-Language` request header).',
    type: String,
    example: 'Operation completed successfully.',
  })
  message!: string;

  @ApiProperty({
    description: 'ISO-8601 UTC timestamp when the response envelope was produced.',
    type: String,
    format: 'date-time',
    example: '2026-11-24T14:00:00.000Z',
  })
  timestamp!: string;

  @ApiProperty({
    description: 'Request URL path (including query string if present).',
    type: String,
    example: '/api/v1/users/me',
  })
  path!: string;

  @ApiProperty({
    description:
      'Server-generated correlation UUIDv4 (also returned in the `X-Request-Id` response header).',
    type: String,
    format: 'uuid',
    example: '550e8400-e29b-41d4-a716-446655440000',
  })
  requestId!: string;
}

export class ValidationErrorIssueDto {
  @ApiProperty({
    description:
      'Name of the invalid request property (empty string when the validation issue is not bound to a single field).',
    type: String,
    example: 'email',
  })
  field!: string;

  @ApiProperty({
    description:
      'Localized validation failure message (`en` or `ar` resolved via `Accept-Language`).',
    type: String,
    example: 'Invalid email address.',
  })
  message!: string;
}

export class ApiErrorResponseDto {
  @ApiProperty({
    description: 'Always `false` for error responses produced by `AllExceptionFilter`.',
    type: Boolean,
    enum: [false],
    example: false,
  })
  success!: false;

  @ApiProperty({
    description: 'HTTP status code.',
    type: Number,
    example: 400,
  })
  statusCode!: number;

  @ApiProperty({
    description:
      'Stable machine-readable error code (`ErrorCode` enum value or uppercase status fallback). Frontend clients should branch on `errorCode` rather than `message`.',
    enum: ErrorCode,
    enumName: 'ErrorCode',
    example: ErrorCode.VALIDATION_FAILED,
  })
  errorCode!: ErrorCode;

  @ApiProperty({
    description:
      'Localized human-readable error summary (`en` or `ar` resolved via `Accept-Language`).',
    type: String,
    example: 'Validation failed.',
  })
  message!: string;

  @ApiPropertyOptional({
    description:
      'Field-level validation failures. Present on `400 Bad Request` (`VALIDATION_FAILED`) and `422 Unprocessable Entity` responses when field issues are available.',
    type: () => [ValidationErrorIssueDto],
  })
  issues?: ValidationErrorIssueDto[];

  @ApiProperty({
    description: 'ISO-8601 UTC timestamp when the error response was produced.',
    type: String,
    format: 'date-time',
    example: '2026-11-24T14:00:00.000Z',
  })
  timestamp!: string;

  @ApiProperty({
    description: 'Request pathname (query parameters stripped to avoid leaking sensitive tokens).',
    type: String,
    example: '/api/v1/auth/login',
  })
  path!: string;

  @ApiProperty({
    description:
      'Server-generated correlation UUIDv4 (also returned in the `X-Request-Id` response header).',
    type: String,
    format: 'uuid',
    example: '550e8400-e29b-41d4-a716-446655440000',
  })
  requestId!: string;
}

export class AcceptedOperationResponseDto {
  @ApiProperty({
    description:
      'Indicates the asynchronous verification or notification workflow was accepted for processing.',
    type: Boolean,
    enum: [true],
    example: true,
  })
  accepted!: true;
}
