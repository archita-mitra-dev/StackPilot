import { getDb } from '../config/firebaseAdmin.js';
import { env } from '../config/env.js';
import { checkChromaHealth } from '../rag/vectorStore.js';
import { logger } from '../utils/logger.js';

const CHECK_TIMEOUT_MS = 5000;

async function checkDependency(name, check) {
  let timeout;
  try {
    await Promise.race([
      check(),
      new Promise((_, reject) => {
        timeout = setTimeout(() => {
          const error = new Error('Readiness check timed out.');
          error.code = 'READINESS_TIMEOUT';
          reject(error);
        }, CHECK_TIMEOUT_MS);
        timeout.unref?.();
      }),
    ]);
    return { status: 'ready' };
  } catch (error) {
    logger.warn('Readiness dependency unavailable', {
      dependency: name,
      errorCode: error.code || error.name || 'UNKNOWN',
    });
    return { status: 'unavailable' };
  } finally {
    clearTimeout(timeout);
  }
}

export async function getReadiness(configuration = env, checks = {}) {
  const checkFirebase = checks.firebase ?? (async () => {
      await getDb().listCollections();
    });
  const [chroma, firebase] = await Promise.all([
    configuration.ragEnabled
      ? checkDependency('chroma', checks.chroma ?? checkChromaHealth)
      : { status: 'disabled' },
    checkDependency('firebase', checkFirebase),
  ]);
  const geminiNeeded = configuration.ragEnabled || configuration.ai.provider === 'gemini';
  const gemini = geminiNeeded
    ? { status: configuration.ai.geminiApiKey ? 'configured' : 'unavailable' }
    : { status: 'disabled' };
  const chatProvider = configuration.ai.provider === 'openrouter'
    ? { status: configuration.ai.openRouterApiKey && configuration.ai.openRouterModel ? 'configured' : 'unavailable' }
    : gemini;
  const dependencies = { chroma, firebase, gemini, chatProvider };
  const status = Object.values(dependencies).every(({ status: dependencyStatus }) => ['ready', 'configured', 'disabled'].includes(dependencyStatus))
    ? 'ready'
    : 'not_ready';
  return { status, dependencies };
}
