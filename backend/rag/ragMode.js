import { env } from '../config/env.js';
import { AppError } from '../utils/AppError.js';

export function assertRagEnabled() {
  if (!env.ragEnabled) {
    throw new AppError('RAG is disabled for this deployment.', {
      statusCode: 503,
      code: 'RAG_DISABLED',
    });
  }
}

export function requireRagEnabled(_request, _response, next) {
  try {
    assertRagEnabled();
    next();
  } catch (error) {
    next(error);
  }
}
