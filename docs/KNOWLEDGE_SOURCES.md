# Knowledge sources

StackPilot can index uploads, GitHub repositories, and public documentation pages in ChromaDB. RAG is enabled by default for local development and disabled by default in production and tests. Imported repositories are fetched through the GitHub REST API; documentation is extracted through Jina Reader. No provider credentials are exposed to the browser.

## Environment

- `GITHUB_TOKEN` raises GitHub API limits and enables access to repositories readable by that token.
- `JINA_API_KEY` is optional for Jina Reader, but recommended for higher usage limits.
- `RAG_ENABLED` explicitly controls vector features. It defaults to `true` in development and `false` in production/tests. Production with RAG disabled does not contact Chroma.
- `CHROMA_URL` points to the Chroma server origin (local default `http://localhost:8000`); it must not include an API path, query, fragment, or embedded credentials. Production RAG requires an explicit remote origin and auth token, and HTTPS by default. See [Chroma deployment](CHROMA_DEPLOYMENT.md).
- `CHROMA_AUTH_TOKEN` is injected into the backend at runtime. `CHROMA_AUTH_HEADER` selects `Authorization` (Bearer token) or `X-Chroma-Token`. Never expose this credential to the browser.
- `CHROMA_ALLOW_INSECURE_HTTP=true` is an explicit exception for a remote, private, controlled network only; it is not suitable for public endpoints.
- `GEMINI_API_KEY` is required for RAG indexing and query embeddings. If RAG is enabled but embeddings are unavailable, RAG requests return an explicit service error. It is not exposed to the browser.

When RAG is enabled, the backend stores source chunks and Gemini embeddings in the `stackpilot_knowledge` Chroma collection. Chroma's server-side storage must itself be durable to preserve data across server restarts. Firestore continues to own repository/documentation records and conversation repository selections.

Chat has an explicit repository context selector. Selecting a repository restricts retrieval to that repository; with no repository selected, retrieval is limited to uploads and documentation. The selection is persisted on each conversation, and vector queries are always scoped by authenticated user ID. Document attachments remain restricted to the attached document.

After upgrading from the old in-memory adapter, enable RAG and re-import repositories or documentation from the Knowledge page to rebuild missing vectors; deterministic source and chunk IDs make retries idempotent and existing metadata is reused. Uploaded files indexed only in the old process cannot be reconstructed after that process has restarted, so their original files must be uploaded again.

For local development, start Chroma bound to loopback with a persistent directory, for example:

```bash
chroma run --host 127.0.0.1 --path ./chroma-data --port 8000
```

## API surface

- `POST /api/v1/repositories/import`, `GET /api/v1/repositories`, `DELETE /api/v1/repositories/:id`
- `POST /api/v1/docs/import`, `GET /api/v1/docs`, `DELETE /api/v1/docs/:id`
- `GET /api/v1/stackoverflow/search?q=...`
- `GET /api/v1/dashboard`, `GET /api/v1/analytics`
- `POST /api/v1/upload` or `POST /api/v1/documents/upload`

All endpoints require the existing Firebase Bearer token.
