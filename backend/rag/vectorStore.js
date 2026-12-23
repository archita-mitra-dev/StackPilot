import { GoogleGenAI } from '@google/genai';
import { ChromaClient } from 'chromadb';
import { createHash } from 'node:crypto';
import { env } from '../config/env.js';
import { createChromaConnectionOptions } from '../config/chromaConnection.js';
import { assertRagEnabled } from './ragMode.js';
import { AppError } from '../utils/AppError.js';

const COLLECTION_NAME = 'stackpilot_knowledge';
const SIMILARITY_THRESHOLD = 0.35;

let collectionPromise;
let chromaClient;
let geminiClient;

export function getChromaConnectionOptions(chromaUrl, configuration = env) {
  return createChromaConnectionOptions(chromaUrl, {
    production: configuration.nodeEnv === 'production',
    allowInsecureHttp: configuration.chromaAllowInsecureHttp,
    explicitlyConfigured: configuration.chromaUrlConfigured,
  });
}

export function getChromaClientOptions(configuration = env) {
  const options = getChromaConnectionOptions(configuration.chromaUrl, configuration);
  if (configuration.chromaAuthToken) {
    options.headers = {
      [configuration.chromaAuthHeader]: configuration.chromaAuthHeader === 'Authorization'
        ? `Bearer ${configuration.chromaAuthToken}`
        : configuration.chromaAuthToken,
    };
  }
  return options;
}

function getChromaClient() {
  if (!chromaClient) chromaClient = new ChromaClient(getChromaClientOptions());
  return chromaClient;
}

export async function checkChromaHealth() {
  assertRagEnabled();
  try {
    await getChromaClient().heartbeat();
    return true;
  } catch {
    throw new AppError('RAG storage is unavailable. Check the configured Chroma service.', {
      statusCode: 503,
      code: 'CHROMA_UNAVAILABLE',
    });
  }
}

function getGeminiClient() {
  if (!geminiClient && env.ai.geminiApiKey) {
    geminiClient = new GoogleGenAI({ apiKey: env.ai.geminiApiKey });
  }
  return geminiClient;
}

async function getCollection() {
  if (!collectionPromise) {
    collectionPromise = getChromaClient().getOrCreateCollection({
      name: COLLECTION_NAME,
      metadata: { 'hnsw:space': 'cosine' },
      embeddingFunction: null,
    }).catch((error) => {
      collectionPromise = undefined;
      throw error;
    });
  }
  return collectionPromise;
}

async function generateEmbeddings(texts) {
  const client = getGeminiClient();
  if (!client) return null;

  for (const model of ['text-embedding-004', 'models/text-embedding-004', 'gemini-embedding-exp-03-07']) {
    try {
      const result = await client.models.embedContent({
        model,
        contents: texts.map((text) => ({ parts: [{ text }] })),
      });
      return result.embeddings.map((embedding) => embedding.values);
    } catch {
      // Try the next supported Gemini embedding model.
    }
  }
  return null;
}

async function generateQueryEmbedding(query) {
  const embeddings = await generateEmbeddings([query]);
  return embeddings?.[0] ?? null;
}

export function chunkText(text, maxChars = 1000) {
  const chunks = [];
  let currentChunk = '';
  const sentences = text.split(/(?<=[.!?])\s+/);

  for (const sentence of sentences) {
    if ((currentChunk + sentence).length > maxChars) {
      if (currentChunk.trim()) chunks.push(currentChunk.trim());
      currentChunk = sentence + ' ';
    } else {
      currentChunk += sentence + ' ';
    }
  }
  if (currentChunk.trim()) chunks.push(currentChunk.trim());
  return chunks;
}

function whereAll(...filters) {
  return { $and: filters };
}

function stableId(...parts) {
  return createHash('sha256').update(parts.join('\0')).digest('hex');
}

export function buildRetrievalWhere(uid, documentId = null, repositoryId = null) {
  if (documentId) return whereAll({ uid }, { sourceId: documentId }, { sourceType: 'upload' });
  if (repositoryId) return whereAll({ uid }, { sourceId: repositoryId }, { sourceType: 'repository' });
  return {
    $and: [
      { uid },
      { $or: [{ sourceType: 'upload' }, { sourceType: 'documentation' }] },
    ],
  };
}

function sourceFromMetadata(metadata) {
  if (metadata?.sourceJson) {
    try {
      return JSON.parse(metadata.sourceJson);
    } catch {
      // Fall back to the scalar fields stored alongside the serialized source.
    }
  }
  return {
    id: metadata?.sourceId,
    type: metadata?.sourceType,
    title: metadata?.sourceTitle || 'Knowledge source',
    ...(metadata?.sourceUrl ? { url: metadata.sourceUrl } : {}),
  };
}

function chunkMetadata(uid, source, chunkIndex) {
  return {
    uid,
    sourceId: source.id,
    sourceType: source.type,
    sourceTitle: source.title,
    sourceUrl: source.url || '',
    sourceJson: JSON.stringify(source),
    chunkIndex,
  };
}

function getChunks(result) {
  return (result.documents || []).map((content, index) => ({
    content: content || '',
    metadata: result.metadatas?.[index] || {},
  })).sort((left, right) => left.metadata.chunkIndex - right.metadata.chunkIndex);
}

function embeddingsUnavailableError() {
  return new AppError('RAG embeddings are unavailable. Configure GEMINI_API_KEY and check Gemini embedding access.', {
    statusCode: 503,
    code: 'EMBEDDINGS_UNAVAILABLE',
  });
}

function chromaUnavailableError() {
  return new AppError('RAG storage is unavailable. Check the configured Chroma service.', {
    statusCode: 503,
    code: 'CHROMA_UNAVAILABLE',
  });
}

export function createVectorStore({
  collectionProvider = getCollection,
  embedTexts = generateEmbeddings,
  embedQuery = generateQueryEmbedding,
  ensureEnabled = () => {},
} = {}) {
  async function withCollection(operation) {
    try {
      return await operation(await collectionProvider());
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw chromaUnavailableError();
    }
  }

  async function addKnowledgeSource(uid, source, content) {
    ensureEnabled();
    const docId = source.id || stableId('source', uid, source.type || '', source.url || source.title || '', content);
    const sourceMetadata = { ...source, id: docId };
    const chunks = chunkText(content);
    if (!chunks.length) {
      throw new AppError('Knowledge source contains no indexable text.', {
        statusCode: 422,
        code: 'KNOWLEDGE_SOURCE_EMPTY',
      });
    }

    let embeddings;
    try {
      embeddings = await embedTexts(chunks);
    } catch {
      throw embeddingsUnavailableError();
    }
    if (!embeddings || embeddings.length !== chunks.length || embeddings.some((embedding) => !embedding?.length)) {
      throw embeddingsUnavailableError();
    }

    await withCollection(async (collection) => {
      const sourceWhere = whereAll({ uid }, { sourceId: docId });
      const existing = await collection.get({ where: sourceWhere, include: ['metadatas'] });
      const ids = chunks.map((_, index) => stableId('chunk', uid, docId, index));
      await collection.upsert({
        ids,
        embeddings,
        documents: chunks,
        metadatas: chunks.map((_, index) => chunkMetadata(uid, sourceMetadata, index)),
      });
      const retainedIds = new Set(ids);
      const obsoleteIds = existing.ids.filter((id) => !retainedIds.has(id));
      if (obsoleteIds.length) await collection.delete({ ids: obsoleteIds });
    });
    return { id: docId, ...sourceMetadata, chunkCount: chunks.length };
  }

  async function addDocument(uid, filename, content) {
    const docId = stableId('upload', uid, filename, content);
    await addKnowledgeSource(uid, { id: docId, type: 'upload', title: filename }, content);
    return { id: docId, filename, type: 'upload' };
  }

  async function listDocuments(uid) {
    ensureEnabled();
    return withCollection(async (collection) => {
      const result = await collection.get({
        where: whereAll({ uid }, { sourceType: 'upload' }),
        include: ['metadatas'],
      });
      const documents = new Map();
      for (const metadata of result.metadatas || []) {
        if (!metadata?.sourceId || documents.has(metadata.sourceId)) continue;
        documents.set(metadata.sourceId, { id: metadata.sourceId, filename: metadata.sourceTitle });
      }
      return [...documents.values()];
    });
  }

  async function getDocument(uid, id) {
    ensureEnabled();
    return withCollection(async (collection) => {
      const result = await collection.get({
        where: whereAll({ uid }, { sourceId: id }, { sourceType: 'upload' }),
        include: ['documents', 'metadatas'],
      });
      const chunks = getChunks(result);
      if (!chunks.length) return null;
      const source = sourceFromMetadata(chunks[0].metadata);
      return {
        id,
        filename: source.title,
        content: chunks.map((chunk) => chunk.content).join('\n'),
        uid,
        source,
      };
    });
  }

  async function deleteKnowledgeSource(uid, id) {
    ensureEnabled();
    await withCollection((collection) => collection.delete({ where: whereAll({ uid }, { sourceId: id }) }));
  }

  async function hasKnowledgeSource(uid, id) {
    ensureEnabled();
    return withCollection(async (collection) => {
      const result = await collection.get({
        where: whereAll({ uid }, { sourceId: id }),
        include: ['metadatas'],
        limit: 1,
      });
      return result.ids.length > 0;
    });
  }

  async function deleteDocument(uid, id) {
    await deleteKnowledgeSource(uid, id);
  }

  async function retrieveRelevantChunks(uid, query, topK = 4, documentId = null, repositoryId = null) {
    ensureEnabled();
    return withCollection(async (collection) => {
      let queryEmbedding;
      try {
        queryEmbedding = await embedQuery(query);
      } catch {
        throw embeddingsUnavailableError();
      }
      if (!queryEmbedding?.length) throw embeddingsUnavailableError();

      const result = await collection.query({
        queryEmbeddings: [queryEmbedding],
        nResults: topK,
        where: buildRetrievalWhere(uid, documentId, repositoryId),
        include: ['documents', 'metadatas', 'distances'],
      });
      const documents = result.documents?.[0] || [];
      const metadatas = result.metadatas?.[0] || [];
      const distances = result.distances?.[0] || [];

      return documents.map((content, index) => {
        const score = 1 - (distances[index] ?? 1);
        return { content: content || '', source: sourceFromMetadata(metadatas[index]), score };
      }).filter((chunk) => chunk.score >= SIMILARITY_THRESHOLD);
    });
  }

  return {
    addKnowledgeSource,
    addDocument,
    listDocuments,
    getDocument,
    deleteDocument,
    deleteKnowledgeSource,
    hasKnowledgeSource,
    retrieveRelevantChunks,
  };
}

const vectorStore = createVectorStore({ ensureEnabled: assertRagEnabled });
export const {
  addKnowledgeSource,
  addDocument,
  listDocuments,
  getDocument,
  deleteDocument,
  deleteKnowledgeSource,
  hasKnowledgeSource,
  retrieveRelevantChunks,
} = vectorStore;
