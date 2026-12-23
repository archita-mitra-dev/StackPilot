import test from 'node:test';
import assert from 'node:assert/strict';
import { getReadiness } from '../services/readinessService.js';

test('RAG-disabled production readiness does not contact Chroma', async () => {
  let chromaChecks = 0;
  const readiness = await getReadiness({
    ragEnabled: false,
    ai: {
      provider: 'openrouter',
      openRouterApiKey: 'test-key',
      openRouterModel: 'test-model',
      geminiApiKey: undefined,
    },
  }, {
    firebase: async () => {},
    chroma: async () => { chromaChecks += 1; },
  });

  assert.equal(readiness.status, 'ready');
  assert.equal(readiness.dependencies.chroma.status, 'disabled');
  assert.equal(readiness.dependencies.gemini.status, 'disabled');
  assert.equal(chromaChecks, 0);
});

test('RAG-enabled local readiness checks Chroma and marks it unavailable on failure', async () => {
  const readiness = await getReadiness({
    ragEnabled: true,
    ai: { provider: 'gemini', geminiApiKey: 'test-key' },
  }, {
    firebase: async () => {},
    chroma: async () => { throw Object.assign(new Error('offline'), { code: 'ECONNREFUSED' }); },
  });

  assert.equal(readiness.status, 'not_ready');
  assert.equal(readiness.dependencies.chroma.status, 'unavailable');
  assert.equal(readiness.dependencies.gemini.status, 'configured');
});
