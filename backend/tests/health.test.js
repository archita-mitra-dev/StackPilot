import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../app.js';

test('health endpoint reports service status', async () => {
  const app = createApp();
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));

  try {
    const { port } = server.address();
    const response = await fetch(`http://127.0.0.1:${port}/health`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      data: { status: 'ok', service: 'ai-developer-copilot-api' },
    });
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test('readiness endpoint returns 503 with non-secret dependency status when dependencies are unavailable', async () => {
  const app = createApp({
    readinessCheck: async () => ({
      status: 'not_ready',
      dependencies: {
        chroma: { status: 'unavailable' },
        firebase: { status: 'ready' },
        gemini: { status: 'configured' },
        chatProvider: { status: 'configured' },
      },
    }),
  });
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));

  try {
    const { port } = server.address();
    const response = await fetch(`http://127.0.0.1:${port}/health/ready`);
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), {
      data: {
        status: 'not_ready',
        dependencies: {
          chroma: { status: 'unavailable' },
          firebase: { status: 'ready' },
          gemini: { status: 'configured' },
          chatProvider: { status: 'configured' },
        },
      },
    });
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test('readiness endpoint returns 200 only when every dependency is ready', async () => {
  const app = createApp({
    readinessCheck: async () => ({
      status: 'ready',
      dependencies: {
        chroma: { status: 'ready' },
        firebase: { status: 'ready' },
        gemini: { status: 'configured' },
        chatProvider: { status: 'configured' },
      },
    }),
  });
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));

  try {
    const { port } = server.address();
    const response = await fetch(`http://127.0.0.1:${port}/health/ready`);
    assert.equal(response.status, 200);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test('protected routes reject requests without a Firebase ID token', async () => {
  const app = createApp();
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));

  try {
    const { port } = server.address();
    const response = await fetch(`http://127.0.0.1:${port}/api/v1/auth/me`);
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), {
      error: {
        code: 'UNAUTHENTICATED',
        message: 'A Firebase ID token is required.',
        requestId: response.headers.get('x-request-id'),
      },
    });
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
