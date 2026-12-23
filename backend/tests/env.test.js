import test from 'node:test';
import assert from 'node:assert/strict';
import { assertProductionConfiguration, resolveRagEnabled } from '../config/env.js';

function validProductionConfiguration(overrides = {}) {
  return {
    nodeEnv: 'production',
    ragEnabled: true,
    chromaUrl: 'https://chroma.example.com',
    chromaUrlConfigured: true,
    chromaAllowInsecureHttp: false,
    chromaAuthToken: 'test-token',
    corsOrigins: ['https://app.example.com'],
    corsOriginsConfigured: true,
    firebase: {
      projectId: 'test-project',
      clientEmail: 'service-account@test-project.iam.gserviceaccount.com',
      privateKey: 'test-private-key',
    },
    ai: {
      provider: 'gemini',
      geminiApiKey: 'test-gemini-key',
      openRouterApiKey: undefined,
      openRouterModel: undefined,
    },
    ...overrides,
  };
}

test('production configuration accepts authenticated remote HTTPS dependencies', () => {
  assert.doesNotThrow(() => assertProductionConfiguration(validProductionConfiguration()));
});

test('production remains ready for normal chat when RAG and Chroma are not configured', () => {
  const configuration = validProductionConfiguration({
    ragEnabled: false,
    chromaUrlConfigured: false,
    chromaAuthToken: '',
    ai: {
      provider: 'openrouter',
      geminiApiKey: '',
      openRouterApiKey: 'test-openrouter-key',
      openRouterModel: 'test-model',
    },
  });
  assert.doesNotThrow(() => assertProductionConfiguration(configuration));
});

test('production configuration requires explicit remote Chroma, auth, Gemini, Firebase, and CORS values', () => {
  const configuration = validProductionConfiguration({
    chromaUrlConfigured: false,
    chromaAuthToken: '',
    corsOriginsConfigured: false,
    firebase: { projectId: '', clientEmail: '', privateKey: '' },
    ai: { provider: 'gemini', geminiApiKey: '' },
  });

  assert.throws(
    () => assertProductionConfiguration(configuration),
    (error) => error.message.includes('CHROMA_URL')
      && error.message.includes('CHROMA_AUTH_TOKEN')
      && error.message.includes('GEMINI_API_KEY')
      && error.message.includes('FIREBASE_PROJECT_ID')
      && error.message.includes('FIREBASE_CLIENT_EMAIL')
      && error.message.includes('FIREBASE_PRIVATE_KEY')
      && error.message.includes('CORS_ORIGIN')
      && !error.message.includes('test-token'),
  );
});

test('production configuration rejects loopback and uncontrolled HTTP Chroma endpoints', () => {
  assert.throws(
    () => assertProductionConfiguration(validProductionConfiguration({ chromaUrl: 'https://localhost:8000' })),
    (error) => error.code === 'CHROMA_LOOPBACK_NOT_ALLOWED',
  );
  assert.throws(
    () => assertProductionConfiguration(validProductionConfiguration({ chromaUrl: 'http://chroma.internal:8000' })),
    (error) => error.code === 'INSECURE_CHROMA_URL',
  );
});

test('production configuration allows explicitly controlled HTTP for remote private services', () => {
  const configuration = validProductionConfiguration({
    chromaUrl: 'http://chroma.internal:8000',
    chromaAllowInsecureHttp: true,
  });
  assert.doesNotThrow(() => assertProductionConfiguration(configuration));
});

test('production configuration rejects malformed Chroma header credentials without echoing them', () => {
  const configuration = validProductionConfiguration({ chromaAuthToken: 'line1\r\nline2' });
  assert.throws(
    () => assertProductionConfiguration(configuration),
    (error) => error.message === 'CHROMA_AUTH_TOKEN must not contain line breaks.'
      && !error.message.includes('line1'),
  );
});

test('non-production configuration does not require production secrets', () => {
  assert.doesNotThrow(() => assertProductionConfiguration({ nodeEnv: 'development' }));
});

test('RAG defaults on for local development and off for production or tests, with explicit overrides', () => {
  assert.equal(resolveRagEnabled('development', undefined), true);
  assert.equal(resolveRagEnabled('test', undefined), false);
  assert.equal(resolveRagEnabled('production', undefined), false);
  assert.equal(resolveRagEnabled('production', true), true);
  assert.equal(resolveRagEnabled('development', false), false);
});
