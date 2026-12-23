# Local and optional production RAG

RAG uses Chroma for vectors and Gemini for embeddings. It is enabled by default in local development and disabled by default in production and tests. When disabled, ordinary chat and fine-tuned inference do not contact Chroma. Document/repository context and vector-only document endpoints return `503 RAG_DISABLED` rather than claiming that grounding succeeded.

Set `RAG_ENABLED=true` to opt in explicitly. If RAG is enabled but Chroma or Gemini embeddings are unavailable, indexing and retrieval return a service error; retrieval does not silently fall back to empty or keyword-only results.

## Local development

`backend/.env.example` enables RAG and points to `http://localhost:8000`. The local server must use durable storage; for example:

```bash
chroma run --host 127.0.0.1 --path ./chroma-data --port 8000
```

Set `GEMINI_API_KEY` for indexing and semantic retrieval. Keep `RAG_ENABLED=true` only when the local Chroma service and Gemini embeddings are configured. RAG readiness checks Chroma heartbeat; `/health/ready` returns `503` if enabled RAG dependencies are unavailable.

## Optional production RAG

Production does not require Chroma credentials or a Chroma service while `RAG_ENABLED=false`, the default. The default `CHROMA_URL` is never contacted in this mode. If production RAG is explicitly enabled, startup requires a remote Chroma origin, an auth token, TLS by default, Gemini embeddings, Firebase, and the active chat provider. Loopback Chroma URLs are rejected so a deployed backend cannot route traffic to a developer's computer.

Choose a managed Chroma service or a self-hosted server on a private network. Configure it to:

- Persist its database directory on durable storage rather than an ephemeral container filesystem.
- Expose the API only to the backend network; do not publish an unauthenticated service to the public internet.
- Require a service credential and terminate TLS with a valid certificate. Keep certificate verification enabled.
- Provide automated encrypted backups, retention, off-site copies, and tested restore procedures.
- Export service health, request latency/error rates, and storage/volume utilization for monitoring.

For self-hosting, use the platform's native stateful service or orchestration configuration to mount durable storage at Chroma's configured data path. Back up Firestore metadata as well as Chroma so the catalogue and its vectors can be restored consistently.

Chroma auth varies by deployment. Configure the service or its private gateway to accept one of the headers StackPilot supports:

| `CHROMA_AUTH_HEADER` | Header sent |
| --- | --- |
| `Authorization` (default) | `Authorization: Bearer <CHROMA_AUTH_TOKEN>` |
| `X-Chroma-Token` | `X-Chroma-Token: <CHROMA_AUTH_TOKEN>` |

If a provider uses another auth scheme, put a private authenticated gateway in front of it and adapt the gateway to one of these headers. Do not disable auth or TLS to work around an incompatible provider.

Use `backend/env.production.example` as the non-secret production template. Configure credentials through the hosting platform's secret manager; do not commit a populated `.env` file.

When opting into production RAG, configure:

- `RAG_ENABLED=true`
- `CHROMA_URL`: explicit remote HTTP(S) origin only; no API path, query, fragment, or embedded credentials. It must not be loopback.
- `CHROMA_AUTH_TOKEN` and `CHROMA_AUTH_HEADER`.
- `CHROMA_ALLOW_INSECURE_HTTP=false` (default). Set to `true` only for a remote endpoint on a private, controlled network whose traffic is protected by infrastructure; never use public HTTP.
- `GEMINI_API_KEY` for embeddings, even if chat uses OpenRouter.
- `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, and `FIREBASE_PRIVATE_KEY`.
- `CORS_ORIGIN`: explicit comma-separated frontend origins.
- If `AI_PROVIDER=openrouter`, `OPENROUTER_API_KEY` and `OPENROUTER_MODEL`.

The backend sends Chroma authentication in an HTTP header, never in the URL. HTTPS uses Node's normal CA and hostname verification. The server does not disable TLS verification in development or production.

## Deploy and verify

1. For production RAG, provision Chroma, durable storage, authentication, TLS/private networking, backups, and monitoring. Otherwise leave `RAG_ENABLED=false` and do not configure Chroma.
2. Set required application values in the platform's secret manager. Keep Firebase service-account and provider credentials out of build logs and frontend variables.
3. Deploy the backend and run `npm ci` followed by `npm start` from `backend/`. Production startup validates core application configuration; Chroma checks run only when RAG is enabled.
4. If RAG is enabled, verify `GET <CHROMA_URL>/api/v2/heartbeat` from the backend network with the configured auth header and TLS. Do not include the token in terminal output or logs.
5. Verify the API's `GET /health/live` and `GET /health/ready` endpoints. Readiness reports Chroma as `disabled` when RAG is off; when enabled it checks the Chroma heartbeat. Firebase is checked and Gemini/chat provider status is reported as configured or unavailable without exposing credentials.
6. If RAG is enabled, import a repository or documentation source through the authenticated API and verify retrieval. Do not use production collections for disposable tests.

`/health/live` indicates only that the API process is alive. `/health/ready` is the readiness gate and returns `503` for unavailable enabled dependencies; it does not expose URLs, credentials, or raw upstream errors.

## Backup, restore, and monitoring

- When production RAG is enabled, alert on Chroma readiness failures, request error rates/latency, storage capacity, and backup age.
- Monitor the durable volume for exhaustion and snapshot failures; capacity exhaustion must page before writes fail.
- Back up Chroma and Firestore on coordinated schedules, encrypt backups, retain copies outside the primary failure domain, and periodically restore both into an isolated environment.
- After restoring vectors, compare representative per-user source counts and retrieval behavior with Firestore metadata before directing traffic.
- Test upgrades and restores against a staging service with a separate URL, token, and volume. Never point validation scripts at the production collection.

No hosted Chroma provider or production credentials are provisioned by this repository. A hosted URL, auth credential, provider-specific storage/backup setup, and valid Firebase/Gemini production credentials must be supplied by the operator before production RAG can be enabled.
