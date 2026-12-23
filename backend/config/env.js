import { z } from 'zod';
import { readFileSync } from 'node:fs';
import { createChromaConnectionOptions } from './chromaConnection.js';

function recoverMultilinePrivateKey() {
  const configured = process.env.FIREBASE_PRIVATE_KEY;
  if (process.env.NODE_ENV === 'production') return configured;
  if (configured?.includes('END PRIVATE KEY')) return configured;

  try {
    const dotenv = readFileSync(new URL('../.env', import.meta.url), 'utf8');
    const match = dotenv.match(/^FIREBASE_PRIVATE_KEY=(.*?)(?=^[A-Z][A-Z0-9_]*=|(?![\s\S]))/ms);
    if (!match) return configured;
    const value = match[1].trim().replace(/^"|"$/g, '');
    return value.replace(/\r?\n/g, '\\n');
  } catch {
    return configured;
  }
}

const parseCsv = (value, fallback) => (value ?? fallback)
  .split(',')
  .map((item) => item.trim())
  .filter(Boolean);

export function resolveRagEnabled(nodeEnv, configuredValue) {
  return configuredValue ?? nodeEnv === 'development';
}

const rawSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  RAG_ENABLED: z.string().regex(/^(true|false)$/i).optional().transform((value) => value === undefined ? undefined : value.toLowerCase() === 'true'),
  PORT: z.coerce.number().int().min(1).max(65535).default(5000),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
  RATE_LIMIT_MAX: z.coerce.number().int().positive().default(30),
  AI_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(10),
  MAX_FILE_SIZE_MB: z.coerce.number().positive().max(50).default(20),
  ALLOWED_FILE_TYPES: z.string().default('pdf,md,txt'),
  FIREBASE_PROJECT_ID: z.string().optional(),
  FIREBASE_CLIENT_EMAIL: z.string().email().optional(),
  FIREBASE_PRIVATE_KEY: z.string().optional(),
  AI_PROVIDER: z.enum(['gemini', 'openrouter']).default('gemini'),
  GEMINI_API_KEY: z.string().min(1).optional(),
  OPENROUTER_API_KEY: z.string().min(1).optional(),
  OPENROUTER_MODEL: z.string().min(1).optional(),
  GITHUB_TOKEN: z.string().min(1).optional(),
  JINA_API_KEY: z.string().min(1).optional(),
  CHROMA_URL: z.string().url().default('http://localhost:8000'),
  CHROMA_ALLOW_INSECURE_HTTP: z.string().regex(/^(true|false)$/i).default('false').transform((value) => value.toLowerCase() === 'true'),
  CHROMA_AUTH_HEADER: z.enum(['Authorization', 'X-Chroma-Token']).default('Authorization'),
  CHROMA_AUTH_TOKEN: z.string().optional(),
  HF_MODEL: z.string().default('Qwen/Qwen2.5-0.5B-Instruct'),
  HF_API_TOKEN: z.string().optional(),
});

const raw = rawSchema.parse({ ...process.env, FIREBASE_PRIVATE_KEY: recoverMultilinePrivateKey() });

export const env = Object.freeze({
  nodeEnv: raw.NODE_ENV,
  ragEnabled: resolveRagEnabled(raw.NODE_ENV, raw.RAG_ENABLED),
  port: raw.PORT,
  corsOrigins: parseCsv(raw.CORS_ORIGIN, 'http://localhost:5173'),
  corsOriginsConfigured: Boolean(process.env.CORS_ORIGIN?.trim()),
  rateLimitWindowMs: raw.RATE_LIMIT_WINDOW_MS,
  rateLimitMax: raw.RATE_LIMIT_MAX,
  aiRateLimitMax: raw.AI_RATE_LIMIT_MAX,
  maxFileSizeBytes: raw.MAX_FILE_SIZE_MB * 1024 * 1024,
  allowedFileTypes: parseCsv(raw.ALLOWED_FILE_TYPES, 'pdf,md,txt').map((type) => type.toLowerCase()),
  firebase: {
    projectId: raw.FIREBASE_PROJECT_ID,
    clientEmail: raw.FIREBASE_CLIENT_EMAIL,
    privateKey: raw.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, '\n'),
  },
  ai: {
    provider: raw.AI_PROVIDER,
    geminiApiKey: raw.GEMINI_API_KEY,
    openRouterApiKey: raw.OPENROUTER_API_KEY,
    openRouterModel: raw.OPENROUTER_MODEL,
  },
  githubToken: raw.GITHUB_TOKEN,
  jinaApiKey: raw.JINA_API_KEY,
  chromaUrl: raw.CHROMA_URL,
  chromaUrlConfigured: Boolean(process.env.CHROMA_URL?.trim()),
  chromaAllowInsecureHttp: raw.CHROMA_ALLOW_INSECURE_HTTP,
  chromaAuthHeader: raw.CHROMA_AUTH_HEADER,
  chromaAuthToken: raw.CHROMA_AUTH_TOKEN,
  hfModel: raw.HF_MODEL,
  hfApiToken: raw.HF_API_TOKEN,
});

export function assertProductionConfiguration(configuration = env) {
  if (configuration.nodeEnv !== 'production') return;

  const missing = [];
  if (configuration.ragEnabled) {
    if (!configuration.chromaUrlConfigured) missing.push('CHROMA_URL');
    if (!configuration.chromaAuthToken?.trim()) missing.push('CHROMA_AUTH_TOKEN');
    if (!configuration.ai.geminiApiKey?.trim()) missing.push('GEMINI_API_KEY');
  } else if (configuration.ai.provider === 'gemini' && !configuration.ai.geminiApiKey?.trim()) {
    missing.push('GEMINI_API_KEY');
  }
  if (!configuration.firebase.projectId?.trim()) missing.push('FIREBASE_PROJECT_ID');
  if (!configuration.firebase.clientEmail?.trim()) missing.push('FIREBASE_CLIENT_EMAIL');
  if (!configuration.firebase.privateKey?.trim()) missing.push('FIREBASE_PRIVATE_KEY');
  if (!configuration.corsOriginsConfigured || configuration.corsOrigins.includes('*')) missing.push('CORS_ORIGIN');
  if (configuration.ai.provider === 'openrouter') {
    if (!configuration.ai.openRouterApiKey?.trim()) missing.push('OPENROUTER_API_KEY');
    if (!configuration.ai.openRouterModel?.trim()) missing.push('OPENROUTER_MODEL');
  }

  if (missing.length) {
    throw new Error(`Production configuration is missing or invalid: ${[...new Set(missing)].join(', ')}.`);
  }
  if (configuration.ragEnabled && /[\r\n]/.test(configuration.chromaAuthToken)) {
    throw new Error('CHROMA_AUTH_TOKEN must not contain line breaks.');
  }

  if (configuration.ragEnabled) {
    createChromaConnectionOptions(configuration.chromaUrl, {
      production: true,
      allowInsecureHttp: configuration.chromaAllowInsecureHttp,
      explicitlyConfigured: configuration.chromaUrlConfigured,
    });
  }
}
