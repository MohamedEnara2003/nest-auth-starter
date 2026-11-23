

export interface ValidationErrorDetail {
  field: string;
  message: string;
}

export interface ApiErrorResponse {
  success: false;
  statusCode: number;
  errorCode: string;
  message: string;
  issues?: ValidationErrorDetail[];
  timestamp: string;
  path: string;
  requestId: string;
}