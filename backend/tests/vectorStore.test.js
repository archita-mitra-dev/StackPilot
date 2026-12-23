import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { ChromaClient } from 'chromadb';
import { createVectorStore, getChromaClientOptions, getChromaConnectionOptions } from '../rag/vectorStore.js';

function matchesWhere(metadata, where) {
  return Object.entries(where).every(([key, condition]) => {
    if (key === '$and') return condition.every((item) => matchesWhere(metadata, item));
    if (key === '$or') return condition.some((item) => matchesWhere(metadata, item));
    return metadata[key] === condition;
  });
}

function createPersistentCollection() {
  const records = new Map();
  return {
    async upsert({ ids, documents, metadatas }) {
      ids.forEach((id, index) => records.set(id, { id, document: documents[index], metadata: metadatas[index] }));
    },
    async delete({ ids, where }) {
      if (ids) {
        ids.forEach((id) => records.delete(id));
        return;
      }
      for (const [id, record] of records) {
        if (matchesWhere(record.metadata, where)) records.delete(id);
      }
    },
    async get({ where }) {
      const selected = [...records.values()].filter((record) => matchesWhere(record.metadata, where));
      return {
        ids: selected.map((record) => record.id),
        documents: selected.map((record) => record.document),
        metadatas: selected.map((record) => record.metadata),
      };
    },
    async query({ where, nResults }) {
      const selected = [...records.values()].filter((record) => matchesWhere(record.metadata, where)).slice(0, nResults);
      return {
        documents: [selected.map((record) => record.document)],
        metadatas: [selected.map((record) => record.metadata)],
        distances: [selected.map(() => 0.1)],
      };
    },
    get ids() {
      return [...records.keys()];
    },
  };
}

function createTestVectorStore(collection, options = {}) {
  return createVectorStore({
    collectionProvider: async () => collection,
    embedTexts: async (texts) => texts.map(() => [1, 0]),
    embedQuery: async () => [1, 0],
    ...options,
  });
}

test('Chroma endpoint mapping preserves protocol and rejects unsupported URL components', () => {
  assert.deepEqual(getChromaConnectionOptions('http://localhost:8000'), {
    host: 'localhost',
    port: 8000,
    ssl: false,
  });
  assert.deepEqual(getChromaConnectionOptions('https://chroma.example'), {
    host: 'chroma.example',
    port: 443,
    ssl: true,
  });
  assert.throws(
    () => getChromaConnectionOptions('http://localhost:8000/api/v2'),
    (error) => error.code === 'INVALID_CHROMA_URL',
  );
  assert.throws(
    () => getChromaConnectionOptions('http://user:pass@localhost:8000'),
    (error) => error.code === 'INVALID_CHROMA_URL',
  );
  assert.throws(
    () => getChromaConnectionOptions('http://localhost:8000?tenant=example'),
    (error) => error.code === 'INVALID_CHROMA_URL',
  );
  assert.throws(
    () => getChromaConnectionOptions('http://localhost:8000/#collection'),
    (error) => error.code === 'INVALID_CHROMA_URL',
  );
  assert.throws(
    () => getChromaConnectionOptions('not-a-url'),
    (error) => error.code === 'INVALID_CHROMA_URL',
  );
  const production = {
    nodeEnv: 'production',
    chromaUrlConfigured: true,
    chromaAllowInsecureHttp: false,
  };
  assert.deepEqual(getChromaConnectionOptions('https://chroma.example', production), {
    host: 'chroma.example',
    port: 443,
    ssl: true,
  });
  assert.throws(
    () => getChromaConnectionOptions('https://localhost:8000', production),
    (error) => error.code === 'CHROMA_LOOPBACK_NOT_ALLOWED',
  );
  assert.throws(
    () => getChromaConnectionOptions('http://chroma.internal:8000', production),
    (error) => error.code === 'INSECURE_CHROMA_URL',
  );
  assert.deepEqual(
    getChromaConnectionOptions('http://chroma.internal:8000', {
      ...production,
      chromaAllowInsecureHttp: true,
    }),
    { host: 'chroma.internal', port: 8000, ssl: false },
  );
});

test('Chroma client options attach configured credentials only as request headers', () => {
  const options = getChromaClientOptions({
    nodeEnv: 'production',
    chromaUrl: 'https://chroma.example',
    chromaUrlConfigured: true,
    chromaAllowInsecureHttp: false,
    chromaAuthHeader: 'X-Chroma-Token',
    chromaAuthToken: 'test-token',
  });
  assert.deepEqual(options, {
    host: 'chroma.example',
    port: 443,
    ssl: true,
    headers: { 'X-Chroma-Token': 'test-token' },
  });
});

test('Chroma SDK heartbeat uses the v2 API path', async () => {
  let requestPath;
  const server = createServer((request, response) => {
    requestPath = request.url;
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ 'nanosecond heartbeat': 123 }));
  });
  server.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));

  try {
    const { port } = server.address();
    const client = new ChromaClient({ host: '127.0.0.1', port });
    assert.equal(await client.heartbeat(), 123);
    assert.equal(requestPath, '/api/v2/heartbeat');
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test('persisted chunks survive store recreation and repository retrieval is isolated', async () => {
  const collection = createPersistentCollection();
  const initialStore = createTestVectorStore(collection);
  await initialStore.addKnowledgeSource('user-a', { id: 'repo-a', type: 'repository', title: 'team/repo-a' }, 'Repository A entry point details.');
  await initialStore.addKnowledgeSource('user-a', { id: 'repo-b', type: 'repository', title: 'team/repo-b' }, 'Repository B entry point details.');
  await initialStore.addKnowledgeSource('user-b', { id: 'repo-a', type: 'repository', title: 'other/repo-a' }, 'Another user private repository.');
  await initialStore.addKnowledgeSource('user-a', { id: 'docs-1', type: 'documentation', title: 'Guides' }, 'Shared technical documentation.');
  const upload = await initialStore.addDocument('user-a', 'notes.txt', 'Persisted upload text.');

  const restartedStore = createTestVectorStore(collection);
  assert.equal(await restartedStore.hasKnowledgeSource('user-a', 'repo-a'), true);
  assert.equal(await restartedStore.hasKnowledgeSource('user-c', 'repo-a'), false);

  const repositoryResults = await restartedStore.retrieveRelevantChunks('user-a', 'entry point', 4, null, 'repo-a');
  assert.deepEqual(repositoryResults.map(({ source }) => source.id), ['repo-a']);

  const unselectedResults = await restartedStore.retrieveRelevantChunks('user-a', 'entry point');
  assert.deepEqual(new Set(unselectedResults.map(({ source }) => source.id)), new Set(['docs-1', upload.id]));
  assert.equal(unselectedResults.some(({ source }) => source.type === 'repository'), false);

  const unavailableEmbeddingStore = createTestVectorStore(collection, { embedQuery: async () => null });
  await assert.rejects(
    unavailableEmbeddingStore.retrieveRelevantChunks('user-a', 'entry point', 4, null, 'repo-a'),
    (error) => error.code === 'EMBEDDINGS_UNAVAILABLE' && error.statusCode === 503,
  );

  assert.deepEqual(await restartedStore.listDocuments('user-a'), [{ id: upload.id, filename: 'notes.txt' }]);
  assert.equal((await restartedStore.getDocument('user-a', upload.id)).content, 'Persisted upload text.');
});

test('repository and document retrieval remain scoped to the authenticated user', async () => {
  const collection = createPersistentCollection();
  const store = createTestVectorStore(collection);
  await store.addKnowledgeSource('user-a', { id: 'repo-1', type: 'repository', title: 'team/repo' }, 'Repository text.');
  await store.addKnowledgeSource('user-b', { id: 'doc-1', type: 'upload', title: 'private.txt' }, 'Private text.');
  await store.addKnowledgeSource('user-a', { id: 'collision-id', type: 'repository', title: 'team/collision' }, 'Repository-only text.');

  assert.deepEqual(await store.retrieveRelevantChunks('user-b', 'text', 4, null, 'repo-1'), []);
  assert.deepEqual(await store.retrieveRelevantChunks('user-a', 'text', 4, 'doc-1'), []);
  assert.deepEqual(await store.retrieveRelevantChunks('user-a', 'text', 4, 'collision-id'), []);
});

test('reindexing a source replaces its old chunks without affecting another user', async () => {
  const collection = createPersistentCollection();
  const store = createTestVectorStore(collection);
  await store.addKnowledgeSource('user-a', { id: 'repo-1', type: 'repository', title: 'team/repo' }, 'Old indexed content.');
  await store.addKnowledgeSource('user-b', { id: 'repo-1', type: 'repository', title: 'other/repo' }, 'Other user content.');

  await store.addKnowledgeSource('user-a', { id: 'repo-1', type: 'repository', title: 'team/repo' }, 'Reindexed content.');

  const userAChunks = await store.retrieveRelevantChunks('user-a', 'content', 4, null, 'repo-1');
  const userBChunks = await store.retrieveRelevantChunks('user-b', 'content', 4, null, 'repo-1');
  assert.deepEqual(userAChunks.map(({ content }) => content), ['Reindexed content.']);
  assert.deepEqual(userBChunks.map(({ content }) => content), ['Other user content.']);
});

test('reindexing is idempotent and removes obsolete chunks only after upsert succeeds', async () => {
  const collection = createPersistentCollection();
  const store = createTestVectorStore(collection);
  const source = { id: 'repo-1', type: 'repository', title: 'team/repo' };

  await store.addKnowledgeSource('user-a', source, 'First chunk. Second chunk.');
  const firstIds = collection.ids;
  await store.addKnowledgeSource('user-a', source, 'First chunk. Second chunk.');
  assert.deepEqual(collection.ids, firstIds);

  await store.addKnowledgeSource('user-a', source, 'Replacement chunk.');
  const results = await store.retrieveRelevantChunks('user-a', 'chunk', 4, null, 'repo-1');
  assert.deepEqual(results.map(({ content }) => content), ['Replacement chunk.']);
  assert.equal(collection.ids.length, 1);
});

test('document IDs are stable for identical user-owned uploads', async () => {
  const collection = createPersistentCollection();
  const store = createTestVectorStore(collection);
  const first = await store.addDocument('user-a', 'notes.txt', 'Same file contents.');
  const retry = await store.addDocument('user-a', 'notes.txt', 'Same file contents.');
  assert.equal(retry.id, first.id);
  assert.equal(collection.ids.length, 1);
});

test('indexing fails explicitly when document embeddings are unavailable', async () => {
  let writes = 0;
  const store = createTestVectorStore({
    async upsert() { writes += 1; },
    async delete() {},
  }, { embedTexts: async () => null });

  await assert.rejects(
    store.addKnowledgeSource('user-a', { id: 'repo-1', type: 'repository', title: 'team/repo' }, 'Repository content.'),
    (error) => error.code === 'EMBEDDINGS_UNAVAILABLE' && error.statusCode === 503,
  );
  assert.equal(writes, 0);
});

test('indexing and retrieval fail explicitly when Chroma is unavailable', async () => {
  const store = createVectorStore({
    collectionProvider: async () => { throw new Error('test connection failure'); },
    embedTexts: async (texts) => texts.map(() => [1, 0]),
    embedQuery: async () => [1, 0],
  });
  await assert.rejects(
    store.addKnowledgeSource('user-a', { id: 'repo-1', type: 'repository', title: 'team/repo' }, 'Repository content.'),
    (error) => error.code === 'CHROMA_UNAVAILABLE' && error.statusCode === 503,
  );
  await assert.rejects(
    store.retrieveRelevantChunks('user-a', 'content'),
    (error) => error.code === 'CHROMA_UNAVAILABLE' && error.statusCode === 503,
  );
});

test('disabled RAG rejects operations before embeddings or persistence are touched', async () => {
  let embeddingCalls = 0;
  let collectionCalls = 0;
  const store = createVectorStore({
    collectionProvider: async () => { collectionCalls += 1; return createPersistentCollection(); },
    embedTexts: async (texts) => { embeddingCalls += 1; return texts.map(() => [1, 0]); },
    embedQuery: async () => { embeddingCalls += 1; return [1, 0]; },
    ensureEnabled: () => {
      const error = new Error('RAG is disabled.');
      error.code = 'RAG_DISABLED';
      throw error;
    },
  });

  await assert.rejects(
    store.addKnowledgeSource('user-a', { id: 'repo-1', type: 'repository' }, 'Text.'),
    (error) => error.code === 'RAG_DISABLED',
  );
  await assert.rejects(
    store.retrieveRelevantChunks('user-a', 'text'),
    (error) => error.code === 'RAG_DISABLED',
  );
  assert.equal(embeddingCalls, 0);
  assert.equal(collectionCalls, 0);
});

test('empty source indexing is rejected without replacing persisted chunks', async () => {
  const collection = createPersistentCollection();
  const store = createTestVectorStore(collection);
  const source = { id: 'repo-1', type: 'repository', title: 'team/repo' };
  await store.addKnowledgeSource('user-a', source, 'Existing content.');
  await assert.rejects(
    store.addKnowledgeSource('user-a', source, '   '),
    (error) => error.code === 'KNOWLEDGE_SOURCE_EMPTY',
  );
  assert.deepEqual(
    (await store.retrieveRelevantChunks('user-a', 'Existing', 4, null, 'repo-1')).map(({ content }) => content),
    ['Existing content.'],
  );
});

test('a failed replacement does not delete the previously indexed source', async () => {
  const collection = createPersistentCollection();
  const store = createTestVectorStore(collection);
  const source = { id: 'repo-1', type: 'repository', title: 'team/repo' };
  await store.addKnowledgeSource('user-a', source, 'Previously indexed content.');
  const upsert = collection.upsert.bind(collection);
  collection.upsert = async () => { throw new Error('test write failure'); };

  await assert.rejects(
    store.addKnowledgeSource('user-a', source, 'Replacement content.'),
    (error) => error.code === 'CHROMA_UNAVAILABLE' && error.statusCode === 503,
  );
  collection.upsert = upsert;
  assert.deepEqual(
    (await store.retrieveRelevantChunks('user-a', 'Previously', 4, null, 'repo-1')).map(({ content }) => content),
    ['Previously indexed content.'],
  );
});
