export class AppError extends Error {
  constructor(message, { status = 500, code = "INTERNAL_ERROR", details } = {}) {
    super(message);
    this.name = "AppError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function asAppError(error) {
  if (error instanceof AppError) return error;
  return new AppError(error?.message || "Unexpected error.");
}
