import test from 'node:test';
import assert from 'node:assert/strict';
import { stableKnowledgeDocumentId } from '../services/knowledgeService.js';

test('Firestore knowledge document IDs are stable and scoped by user and source type', () => {
  const first = stableKnowledgeDocumentId('user-a', 'repository', 'owner/repo');
  assert.equal(stableKnowledgeDocumentId('user-a', 'repository', 'owner/repo'), first);
  assert.notEqual(stableKnowledgeDocumentId('user-b', 'repository', 'owner/repo'), first);
  assert.notEqual(stableKnowledgeDocumentId('user-a', 'documentation', 'owner/repo'), first);
});
