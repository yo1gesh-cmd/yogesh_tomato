// One error shape for the whole API:
// { "error": { "code": "...", "message": "...", "details": [...] } }
export class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const badRequest = (message, details) => new ApiError(400, 'VALIDATION_ERROR', message, details);
export const forbidden = (message = 'You are not allowed to do this') => new ApiError(403, 'FORBIDDEN', message);
export const notFound = (what) => new ApiError(404, 'NOT_FOUND', `${what} not found`);
export const conflict = (code, message) => new ApiError(409, code, message);

export function unknownRoute(req) {
  throw new ApiError(404, 'NOT_FOUND', `No route for ${req.method} ${req.path}`);
}

// Express knows this is the error handler because it takes 4 arguments.
export function errorHandler(err, req, res, next) {
  if (res.headersSent) return next(err);

  let error = err;
  if (err.type === 'entity.parse.failed') error = badRequest('Body is not valid JSON');
  else if (err.type === 'entity.too.large') error = new ApiError(413, 'BODY_TOO_LARGE', 'Body is too large');
  else if (!(err instanceof ApiError) && err.status >= 400 && err.status < 500) {
    error = new ApiError(err.status, 'BAD_REQUEST', 'The request could not be read');
  } else if (!(err instanceof ApiError)) {
    console.error(err);
    error = new ApiError(500, 'SERVER_ERROR', 'Something went wrong on our side');
  }

  const body = { code: error.code, message: error.message };
  if (error.details) body.details = error.details;
  res.status(error.status).json({ error: body });
}
