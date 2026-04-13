# SENTIENT MVP

Dockerized research stack: **FastAPI** backend, **React** static UI (nginx), **Postgres**. Ingest signals from RSS and other connectors, optional **Qdrant** + embeddings for RAG chat, optional **Redis/RQ** + **n8n** for async workflows.

**Repository:** [github.com/shazily/sentient](https://github.com/shazily/sentient)

> This tree is the **MVP** layout (ports and compose files are scoped so they do not collide with a separate full `sentient/` product stack). See `SENTIENT_MVP_FINAL_CURSOR_PROMPT.md` for the build spec and `SENTIENT_MVP_SPEC_GAP.md` for the gap checklist.

## Quick start (slim stack)

Three services: Postgres, API, static web (no Redis/n8n/Qdrant in the default compose file).

1. Copy `.env.example` to `.env` and set at least **`SECRET_KEY`** and **`ENCRYPTION_KEY`** (see comments in `.env.example`).
2. Optionally set **`POSTGRES_PASSWORD`** (must stay in sync with how you construct `DATABASE_URL` if you override it). The default in `docker-compose.yml` is a **local-only placeholder**, not a production secret.
3. Optionally set **`MVP_SEED_ADMIN_PASSWORD`** (and `MVP_SEED_ADMIN_EMAIL`) so the API can create a first admin user on boot. If unset, no seed password is applied from compose.
4. Run:

   ```bash
   docker compose up --build -d
   ```

5. Open **http://localhost:5174** (static web) and **http://localhost:3066/docs** (API OpenAPI).

### Default host ports (slim)

| Service        | Host port |
|----------------|-----------|
| Web (nginx)    | **5174**  |
| API (Uvicorn)  | **3066**  |
| Postgres       | **55435** |

- **Poll now** runs **synchronously** in the API when **`REDIS_URL` is unset**: the API fetches the feed, matches keywords, and persists new `Signal` rows (cap `MAX_SIGNALS_PER_SYNC_POLL`, default 80). When **`REDIS_URL` is set**, poll can return **202** and a worker can call n8n instead.
- **Signals** + ingest webhook + chat live in the API; vector upsert runs when `QDRANT_URL` is set.

## Full stack (Redis, worker, Qdrant, Ollama)

```bash
docker compose -f docker-compose.full.yml --env-file .env up -d --build
```

Defaults and port overrides are documented in `docker-compose.full.yml` and the spec markdown.

### Using an existing n8n

Do not start a second n8n unless you intend to. Point **`N8N_WEBHOOK_*`** env vars at URLs your existing n8n exposes, reachable from the API/worker containers (often `http://host.docker.internal:...` on Docker Desktop). Align **`INGEST_WEBHOOK_SECRET`** with your workflows.

## Security and publishing

- **Never commit `.env`** or real API keys, JWT secrets, operator passwords, or production database passwords. This repo’s `.gitignore` excludes `.env` and build artifacts.
- Replace compose **defaults** for Postgres and seed admin in any shared or production environment.
- **Footer / blog branding** is optional and env-driven: `VITE_SITE_CREDIT`, `VITE_LINKEDIN_URL`, `VITE_BLOG_AUTHOR_NAME` (see `.env.example`).

## GitHub release (maintainers)

1. Confirm a clean working tree and that sensitive files are not tracked (`git status`).
2. Tag the release (example **v1.1.0**, aligned with `frontend/package.json` version when you bump it):

   ```bash
   git tag -a v1.1.0 -m "SENTIENT MVP v1.1.0"
   git push origin main --tags
   ```

3. On GitHub: **Releases → Draft a new release**, pick the tag, publish (or use `gh release create v1.1.0 --generate-notes` if the GitHub CLI is authenticated).

The agent environment cannot push to your GitHub account without your credentials; run the push and release steps locally or in CI.

## Verify and automation scripts

- **`scripts/verify-mvp-slim-stack.ps1`** — health, connectors, poll behavior.
- **`scripts/ship-mvp-slim.ps1`** / **`scripts/deploy-stack.ps1`** — stack-oriented automation (see script headers).

## Capabilities (summary)

- Pluggable LLM providers; chat uses Qdrant + embeddings when configured, else keyword-style retrieval over `Signal` rows.
- Connectors: RSS, REST/open data, scraper (Playwright in API for slim sync path), upload placeholder.
- **Signals**: persisted via **`/api/webhooks/ingest-complete`**; Admin and product UI surfaces.
- **Frameworks**: Admin → Frameworks; seeds on startup.
- User auth, access requests, blog, and admin surfaces as implemented in this branch.

## License

Align with your organization’s policy. If you track the upstream [shazily/sentient](https://github.com/shazily/sentient) repository, use the same **GPL-3.0** license file there for consistency.
