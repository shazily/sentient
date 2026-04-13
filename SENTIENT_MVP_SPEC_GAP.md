# SENTIENT MVP — spec vs codebase gap

**Spec source:** `SENTIENT_MVP_FINAL_CURSOR_PROMPT.md`  
**Codebase root:** `e:\Sentient\MVP` (as of this document)  
**Legend:** ✅ done / partial · ⚠️ diverges from spec or environment-dependent · ❌ missing · N/A not applicable

---

## Executive summary

The repo now implements the **core spec pipeline in code**: `Signal` + `AnalysisFramework` (with seeds), **Alembic** baseline, optional **Redis/RQ** (`POST .../poll` → **202** when `REDIS_URL` is set), **`n8n_client`** + worker job, **`POST /api/webhooks/ingest-complete`** (secret, dedup, keyword gate, **persist `Signal`**, optional embed + Qdrant), **embeddings + Qdrant search**, **real chat** (embed → Qdrant or SQL fallback → `LLMProvider.complete` + citations), **signals + classification** routes, **admin frameworks** + **clear signals** + overview KPIs, and **frontend** routes for **Signals**, **Research** (including **202 poll** UX), and **Admin → Frameworks**.

**Two run modes:**

| Mode | Compose | What you get |
|------|---------|--------------|
| **Slim** | `docker-compose.yml` | API + Postgres + web on **55435 / 3066 / 5174**. Optional **env passthrough** for `REDIS_URL`, `QDRANT_URL`, `OLLAMA_URL`, n8n webhook URLs, `INGEST_WEBHOOK_SECRET` — no Redis/n8n/Qdrant/worker **containers** unless you attach them yourself. |
| **Full** | `docker-compose.full.yml` | Named stack **`sentient-mvp-full`**, network **`mvp_stack_net`**, default host ports **55436, 6380, 6334, 5679, 11435, 3080, 5175** (overridable). Includes **db, redis, n8n, qdrant, ollama, api, worker, web**. |

**Operational gaps vs “hands-off demo”:** **`docker-compose.full.yml` does not start a second n8n by default** — set **`N8N_WEBHOOK_*`** to your **existing** n8n (or use **`--profile bundled-n8n`** only for an isolated copy). **End-to-end** “poll → n8n → webhook → signal” needs matching webhook URLs + **`INGEST_WEBHOOK_SECRET`**. **Playwright** in the API image: **`backend/Dockerfile`** pins **`python:3.11-slim-bookworm`** and runs **`playwright install-deps chromium`** + **`playwright install chromium`** so **`docker compose build api`** succeeds; runtime scraping can still depend on target sites and resource limits.

**Repeatable smoke:** **`scripts/smoke-full-stack.ps1`**. **`scripts/import-n8n-rss-workflow.ps1`** applies **only** to the optional **bundled** n8n profile. If host **6334** is taken, set **`MVP_QDRANT_PUBLISH_PORT`** (see `.env.example`).

---

## 0. Port coexistence (other Docker stacks on this machine)

**Discovery (repo-relative under `e:\Sentient`):**

| Stack | Compose path | Host ports to respect |
|-------|----------------|----------------------|
| **MVP slim** (current) | `MVP/docker-compose.yml` | **55435** (Postgres), **3066** (API), **5174** (web) |
| **MVP full** | `MVP/docker-compose.full.yml` | Defaults **55436, 6380, 6334, 5679, 11435, 3080, 5175** (see prompt + `.env.example`) |
| **Main Sentient** | `sentient/infrastructure/docker-compose.yml` (+ `prod`) | **3077** (API), **5432**, **6379**, **6333**, **5678**, **11434**, optional **5050** (pgAdmin) |
| **Sentient dev** | `sentient/docker-compose.yml` | **3077**, **5432** (override `POSTGRES_PORT`), **6379**, **6333** |

The build spec **`SENTIENT_MVP_FINAL_CURSOR_PROMPT.md`** describes **full MVP** host ports; **`docker-compose.full.yml`** implements that story. **`docker-compose.yml`** remains the **slim** three-service stack with **non-colliding** ports vs full (see table above).

---

## 1. Infrastructure & Docker

| Spec item | Status | Notes |
|-----------|--------|--------|
| `redis` service | ⚠️ | **Full compose:** ✅ in `docker-compose.full.yml`. **Slim compose:** ❌ not bundled; set `REDIS_URL` only if you run Redis elsewhere. |
| `n8n` service | ⚠️ | **Full:** ✅. **Slim:** ❌; pass `N8N_WEBHOOK_*` to reach external n8n. |
| `qdrant` service | ⚠️ | **Full:** ✅. **Slim:** ❌; optional `QDRANT_URL` to external Qdrant. |
| `ollama` service | ⚠️ | **Full:** ✅ optional service. **Slim / prod:** often **`host.docker.internal`** or remote `OLLAMA_URL`. |
| `worker` service (RQ) | ⚠️ | **Full:** ✅ (`rq worker … ingest`). **Slim:** ❌; required for **202** poll jobs when using Redis. |
| `api` + `db` + `web` | ✅ | Slim + full both include these roles. |
| Postgres host | ⚠️ | Slim **55435**; full default publish **55436** → container `5432`. |
| API host | ⚠️ | Slim **3066**; full default **3080**. |
| Web host | ⚠️ | Slim **5174**; full default **5175**. |
| Compose `name` / dedicated network | ⚠️ | **Full:** ✅ `name: sentient-mvp-full`, `mvp_stack_net`. **Slim:** default unnamed network (by design). |
| Env: `REDIS_URL`, `QDRANT_URL`, `OLLAMA_URL`, `N8N_*`, `INGEST_WEBHOOK_SECRET` | ✅ | Documented in **`.env.example`**; slim **api** service passes optional vars through. |

---

## 2. Dependencies (backend)

| Spec package / use | Status | Notes |
|--------------------|--------|--------|
| FastAPI, SQLModel, asyncpg, httpx, feedparser | ✅ | `requirements.txt`. |
| `cryptography` / Fernet | ✅ | `crypto.py`. |
| `rq` + Redis | ✅ | Listed; used when `REDIS_URL` set. |
| `qdrant-client` | ✅ | Listed; `services/vector_store.py`. |
| `psycopg2-binary` | ✅ | Alembic / sync paths. |
| `playwright` | ⚠️ | Used in API for scraper; **Dockerfile** installs Chromium deps + browser; target-site behavior may still vary at runtime. |
| `apscheduler` | ✅ | **Removed** from `requirements.txt` (was unused). |
| `alembic` | ✅ | `backend/alembic/` present; run **`alembic upgrade head`** for migration-managed schema. |

---

## 3. Data model (`models.py` + `init_db`)

| Spec table / field | Status | Notes |
|--------------------|--------|--------|
| `LLMProviderConfig` (+ `last_model_sync_at` etc.) | ✅ | Aligns closely; extra fields possible. |
| `Connector`, `Keyword` | ✅ | Core connector model present. |
| `ConnectorRun`, `AuditEvent` | ✅ | **Extra** vs minimal spec; useful for runs/audit. |
| `Signal` | ✅ | Persisted; used by webhook, chat, classification, Qdrant upsert. |
| `AnalysisFramework` | ✅ | Seeded + admin CRUD (non-builtin). |
| Seed frameworks `general` / `bpm6` | ✅ | `general` active, `bpm6` inactive at seed. |
| ChatSession / ChatMessage | ✅ | RAG path stores usage metadata where applicable. |

---

## 4. Backend routes & services

### 4.1 LLM providers (`/api/admin/providers`)

| Spec | Status | Notes |
|------|--------|--------|
| CRUD, activate, models, test | ✅ | `routes/admin_providers.py`. |
| `cloud_ollama` / extra types | ✅ | **Beyond** spec’s short list; still pluggable. |
| “No provider” JSON error on chat | ✅ | Returns JSON-style `{"error": "...“}` string when no provider (see `chat_service.py`). |

### 4.2 Connectors (`/api/connectors`)

| Spec | Status | Notes |
|------|--------|--------|
| CRUD, keywords, status | ✅ | Present. |
| `POST .../poll` → **202 + queued job** | ⚠️ | **202** when `ingest_queue()` is non-null (**`REDIS_URL`** + worker). Otherwise **sync** **200** + poll body (dev-friendly fallback). |
| Worker / n8n trigger | ⚠️ | **RQ job** calls `n8n_client.trigger_workflow_sync` when queued path used; sync path still **in-process** ingestion. |
| `POST /preview-draft` (wizard probe) | ✅ | **Extra**. |
| Preview / test / runs endpoints | ✅ | **Extra** vs spec Phase 2 list. |

### 4.3 Webhooks (`POST /api/webhooks/ingest-complete`)

| Spec | Status | Notes |
|------|--------|--------|
| Secret header, dedup, keyword filter, save Signal, embed, Qdrant | ✅ | `routes/webhooks.py`; optional vector upsert when `QDRANT_URL` + embedding succeeds. |

### 4.4 Signals & classification

| Spec | Status | Notes |
|------|--------|--------|
| `routes/signals.py`, list/detail | ✅ | Implemented. |
| `POST .../classify`, batch, classify text | ✅ | `services/classification.py`. |

### 4.5 Embeddings & Qdrant

| Spec | Status | Notes |
|------|--------|--------|
| `services/embeddings.py`, Ollama nomic-embed-text | ✅ | Default model `OLLAMA_EMBED_MODEL` / `nomic-embed-text`. |
| Qdrant client, collection, upsert / search | ✅ | `services/vector_store.py`; startup `ensure_collection()` from `main.py` (best-effort). |

### 4.6 Chat (`/api/chat`)

| Spec | Status | Notes |
|------|--------|--------|
| Sessions CRUD + messages | ✅ | `routes/chat.py`. |
| `answer()` = embed query + Qdrant + LLM + citations | ⚠️ | **✅** when `QDRANT_URL` + embeddings work; **SQL `ilike` fallback** on signals if vectors unavailable. |

### 4.7 Admin system

| Spec | Status | Notes |
|------|--------|--------|
| Health, stats | ✅ | Includes signal KPIs where implemented. |
| Frameworks admin | ✅ | `routes/admin_frameworks.py` + Admin UI tab. |
| System tab “clear all signals” | ✅ | `POST /api/admin/system/clear-signals` + modal (reason + audit). |

### 4.8 n8n client & queue

| Spec | Status | Notes |
|------|--------|--------|
| `services/connectors/n8n_client.py` | ✅ | Webhook map + trigger. |
| `services/queue.py`, RQ Queue | ✅ | When `REDIS_URL` set. |
| `workers/ingest.py` | ✅ | `run_poll` job. |

---

## 5. n8n workflows (spec § “five n8n workflows”)

| Workflow | Status | Notes |
|----------|--------|--------|
| RSS → webhook → FastAPI ingest | ⚠️ | **Backend + docs** ready; **n8n canvas** must be built/imported per `n8n_workflows/README.md` + RSS guide. |
| REST / OpenData | ⚠️ | **`N8N_WEBHOOK_*`** wiring + markdown guides (`WORKFLOW_REST_OPENDATA.md`); not auto-provisioned. |
| Scraper | ⚠️ | Same; `WORKFLOW_SCRAPER.md`. In parallel, **Playwright-in-API** path still exists for slim sync scraping. |
| PDF upload | ⚠️ | `WORKFLOW_PDF.md`; `upload` connector type may still be limited vs full product vision. |

---

## 6. Frontend

| Spec screen / path | Status | Notes |
|---------------------|--------|--------|
| Research `/` — 3-column, pills, cited assistant layout | ⚠️ | **Research** page exists with real chat API + **202 poll** messaging; layout may still be **simpler** than prompt mockups. |
| Signals `/signals` | ✅ | `pages/Signals.tsx` + route. |
| Connectors `/connectors` grid + `/connectors/new` | ⚠️ | **`/connectors` may redirect** into Admin; wizard patterns align with “admin-first” MVP. |
| Admin: Models · **Frameworks** · System | ✅ | **Frameworks** tab + KPI tiles + clear signals (modals). |
| Shared components (`ConnectorCard`, `SignalRow`, etc.) | ❌ | No dedicated `frontend/src/components/` library; logic largely in **page** files. |
| `hooks/`, `types.ts` | ❌ | Not present as spec file tree (`api.ts` centralizes calls). |
| “Frontend last, no mocks” | ⚠️ | Calls **real APIs**; full **n8n** story still **operator-configured**. |

---

## 7. Security (spec § “Security requirements”)

| Spec | Status | Notes |
|------|--------|--------|
| Fernet for stored secrets | ✅ | Providers + connector auth. |
| Keys not returned on GET | ✅ | Preview only. |
| CORS from `FRONTEND_URL` | ✅ | Not `*`. |
| `INGEST_WEBHOOK_SECRET` on ingest webhook | ✅ | Enforced on `ingest-complete` when secret configured. |
| `.env` gitignored, `.env.example` | ✅ | Slim + full variables documented. |
| `ADMIN_TOKEN` / `x-admin-token` | ✅ | **Extra** vs spec’s listed env vars; useful for mutations. |

---

## 8. Definition of done (spec closing checklist)

| # | Spec step | Current MVP |
|---|-----------|---------------|
| 1 | Clone, `.env`, `docker compose up` | ✅ Slim **or** full (`docker-compose.full.yml`); follow **`.env.example`**. |
| 2 | `ollama pull` (LLM + embed) | ⚠️ **Full compose** includes Ollama service; models still **operator-pulled**. |
| 3 | Open web UI (5173 in spec) | ⚠️ **5174** slim / **5175** full defaults. |
| 4 | Admin → Models: configure + activate | ✅ |
| 5 | Connectors: RSS + keyword + Poll → **signals ingested** | ⚠️ **Signals** are created on **`/api/webhooks/ingest-complete`** (n8n → API). **Sync poll** without the async+n8n pipeline does **not** alone replace that path. |
| 6 | See signals with badges | ✅ **Signals** page (+ classification actions). |
| 7 | Classify unclassified | ✅ |
| 8 | Research: cited climate answer | ⚠️ | **✅** when provider + (Qdrant **or** SQL fallback) + corpus exist; quality depends on data and models. |
| 9 | Admin → Frameworks: custom framework | ✅ |
| 10 | Re-classify signal | ✅ |

---

## 9. Suggested alignment order (maps to spec BUILD ORDER)

**Status:** the numbered build order from the prompt is **implemented** for the core MVP slice. **Closed for this track** means: code paths exist, slim async + verify scripts land green when infra matches, and remaining items are **optional polish / scale / second n8n profile** (see §11).

1. **Operational:** run **`scripts/ship-mvp-slim.ps1`** (or **`touchless-provision-mvp-n8n.ps1`**) for RSS workflow + **`verify-mvp-slim-stack.ps1 -FullChain`**; or **`docker-compose.full.yml`** + **`scripts/import-n8n-rss-workflow.ps1`** when using **bundled** n8n.  
2. ~~**Playwright in API Docker image**~~ **Done** — Dockerfile installs Chromium + deps (§1 executive summary).  
3. ~~**Remove `apscheduler`**~~ **Done**.  
4. **Optional:** UI parity with long prompt (Research density, shared component library, connectors grid).  
5. **Optional:** touchless **importable n8n JSON** for **non-RSS** connector types (REST / scraper / PDF) beyond docs in `n8n_workflows/`.

---

## 11. Backlog inventory (post–MVP-build close)

Sources: **`sentient/ADMIN_BACKLOG.md`**, this gap doc, **`SENTIENT_MVP_FINAL_CURSOR_PROMPT.md`**.

### 11.1 Admin backlog — done vs still open

| Area | In MVP code today | Still open (ADMIN_BACKLOG) |
|------|-------------------|----------------------------|
| **P0** Overview, providers, connectors, frameworks, system health/clear | Largely satisfied | Minor: “alerts” copy can expand as ops mature |
| **P1** Audit, provider test, connector test + runs, safe destructive UX | Backend + most UI | **Next:** first-class **modals** instead of `window.confirm`; **role gate** on mutations outside Admin; **provider health trend** / historical diagnostics view |
| **P2** RBAC, config versioning, multi-workspace, alert routing, compliance exports | Not in MVP | Entire **P2** track deferred |
| **Hardening §Task 2** (schema / API) | `AuditEvent`, `ConnectorRun`, `retention_days`, `token_usage` / `latency_ms` on `ChatMessage` + `Signal`, fingerprint on `Signal` | **Postgres FTS** for context search (spec asked FTS; chat path still uses **ILIKE** keyword fallback); **connector registry** pattern if you add many source types |

### 11.2 Spec / product gaps (not blockers for “MVP runs”)

| Item | Notes |
|------|--------|
| **Ports** | Spec mentions **5173**; slim default **5174** / full **5175** — document-only unless you align compose. |
| **Ollama models** | Compose can start Ollama; **operator** still runs `ollama pull` for embed + chat models. |
| **Research “cited climate” quality** | Depends on corpus, embeddings, and active provider — functionally present, not a fixed benchmark. |
| **n8n second instance** | Full compose defaults to **external** n8n URLs; **bundled** n8n is a **profile** + import script. |
| **Frontend structure** | Spec example `components/`, `hooks/`, `types.ts` — optional; pages carry logic today. |

### 11.3 Automated tests in this repo

There is **no** `pytest` suite or **Playwright** E2E under `e:\Sentient\MVP` (excluding `node_modules`). Quality gates today are **build + PowerShell smoke** (see §12).

---

## 12. Verification inventory — what we actually run

| Check | Command / script | What it proves |
|-------|------------------|----------------|
| **Frontend compile** | `npm run build` in **`frontend/`** | TypeScript + Vite production bundle |
| **Slim stack + async** | **`scripts/verify-mvp-slim-stack.ps1`** (optional **`-SkipDockerUp`**) | `GET /api/health`, `GET /api/connectors` (≥1 connector), `POST .../poll` → **202** or **200**; with default: **`docker compose --profile async up -d --build`** |
| **Worker → n8n chain** | Same script **`-FullChain`** | Worker logs show RQ **`run_poll`** completion; optional **new `Signal`** for that connector |
| **Static web** | **`-CheckWeb`** (optional **`-WebBase`**) | HTTP **2xx** from nginx/static UI (default **5174**) |
| **Touchless n8n + ship** | **`scripts/touchless-provision-mvp-n8n.ps1`** / **`scripts/ship-mvp-slim.ps1`** | Network/env + RSS workflow + async compose + verify **`-FullChain`** |
| **Full compose smoke** | **`scripts/smoke-full-stack.ps1`** | **`docker-compose.full.yml`**: health, create RSS connector, **`ingest-complete`** webhook → signal listed, **poll 202** (warns if n8n workflow not active) |
| **API image build** | `docker compose build api` (or up **--build**) | Includes **Playwright** Chromium install in image |

**Not covered by scripts (manual / external):** browser flows (Admin tabs, Research chat UI, classification buttons), LLM quality, Qdrant/Ollama availability beyond what env provides, non-RSS n8n paths end-to-end.

---

## 13. Quick reference — files spec expects

| Spec path | Status |
|-----------|--------|
| `backend/routes/webhooks.py` | ✅ |
| `backend/routes/signals.py` | ✅ |
| `backend/routes/admin_frameworks.py` | ✅ |
| `backend/services/queue.py` | ✅ |
| `backend/services/connectors/n8n_client.py` | ✅ |
| `backend/services/embeddings.py` | ✅ |
| `backend/services/classification.py` | ✅ |
| `backend/workers/ingest.py` | ✅ |
| `backend/alembic/` (migrations) | ✅ |
| `frontend/src/pages/Signals.tsx` | ✅ |
| `frontend/src/components/*` | ❌ (not required for MVP function; spec example tree) |
| `frontend/src/hooks/*`, `types.ts` | ❌ (optional structure) |

---

*Update this file when major spec slices land. Last aligned: MVP build track **closed** with verify/ship scripts, Playwright Dockerfile fix, Research right-rail citations, Sources audit snippet; backlog + verification inventory in **§11–§12**.*
