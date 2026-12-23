import { isIP } from 'node:net';
import { AppError } from '../utils/AppError.js';

function isLoopbackHost(hostname) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  const version = isIP(host);
  if (version === 4) return host.startsWith('127.');
  return version === 6 && (host === '::1' || host.startsWith('::ffff:127.'));
}

export function createChromaConnectionOptions(chromaUrl, {
  production = false,
  allowInsecureHttp = false,
  explicitlyConfigured = true,
} = {}) {
  let url;
  try {
    url = new URL(chromaUrl);
  } catch {
    throw new AppError('CHROMA_URL must be a valid HTTP(S) server origin.', {
      statusCode: 500,
      code: 'INVALID_CHROMA_URL',
    });
  }

  if (!['http:', 'https:'].includes(url.protocol) || url.pathname !== '/' || url.search || url.hash || url.username || url.password) {
    throw new AppError('CHROMA_URL must be an HTTP(S) server origin without a path, query, hash, or embedded credentials.', {
      statusCode: 500,
      code: 'INVALID_CHROMA_URL',
    });
  }

  if (production && !explicitlyConfigured) {
    throw new AppError('CHROMA_URL must be explicitly configured in production.', {
      statusCode: 500,
      code: 'CHROMA_CONFIGURATION_REQUIRED',
    });
  }

  if (production && isLoopbackHost(url.hostname)) {
    throw new AppError('Production CHROMA_URL must point to a remote Chroma service, not loopback.', {
      statusCode: 500,
      code: 'CHROMA_LOOPBACK_NOT_ALLOWED',
    });
  }

  if (production && url.protocol === 'http:' && !allowInsecureHttp) {
    throw new AppError('Production Chroma requires HTTPS unless controlled private-network HTTP is explicitly enabled.', {
      statusCode: 500,
      code: 'INSECURE_CHROMA_URL',
    });
  }

  return {
    host: url.hostname,
    port: Number(url.port) || (url.protocol === 'https:' ? 443 : 80),
    ssl: url.protocol === 'https:',
  };
}
