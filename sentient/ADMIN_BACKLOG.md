# SENTIENT Admin Backlog

This backlog tracks production-grade Admin capabilities for SENTIENT MVP and the immediate post-MVP hardening track.

## P0 - Foundation (must have)

1. Overview dashboard
   - KPIs: signals total, signals in last 24h, connector count/errors, unclassified count
   - Alerts: no active provider, connector failures, classification backlog
2. Provider lifecycle management
   - Add/update/delete providers
   - Activate provider
   - Fetch models + set active model
   - Encrypted key storage with masked previews only
3. Connector operations center
   - CRUD connectors
   - Keyword management
   - Manual poll and status
4. Framework operations
   - List frameworks
   - Activate framework
5. System operations
   - Health endpoint
   - Stats endpoint
   - Clear signals/reset polls controls

## P1 - Reliability & governance

1. Audit trail
   - Record admin actions (providers/connectors/system)
   - Expose audit feed in Admin UI
2. Provider diagnostics
   - Connection test endpoint with latency/status
   - Last successful model-fetch timestamp
3. Connector diagnostics
   - Test connection endpoint independent of poll save flow
   - Recent run history table (success/failure counts, timings)
4. Safe change UX
   - Confirm destructive actions
   - Display impact hints before framework/provider activation

## P2 - Production scale

1. Role-based admin access
2. Config versioning and rollback
3. Multi-workspace admin controls
4. Alert routing (webhook/email/slack)
5. Compliance exports (audit snapshots)

## Implemented in this iteration

- Added backend `AuditEvent` table and event logging hooks
  - Provider create/update/delete/activate
  - Connector create/update/delete/poll
- Added `/api/admin/overview` endpoint with KPIs + alerts
- Added `/api/admin/audit` endpoint for recent admin events
- Extended Admin System tab to render:
  - Overview KPI cards
  - Alert list
  - Recent admin activity feed
- Added provider diagnostics endpoint `POST /api/admin/providers/{id}/test`
  - Returns `ok`, `latency_ms`, `models_count`, and error details
  - Persists `last_model_sync_at` when model listing succeeds
- Added connector diagnostics and run history:
  - `POST /api/connectors/{id}/test` for non-ingestion connection checks
  - `GET /api/connectors/{id}/runs` for recent execution history
  - New `ConnectorRun` table to persist test/poll status and counts
- Extended Admin UI System tab:
  - Connector diagnostics actions (test connection / view runs)
  - Connector run history panel
  - Provider connection-test action and result inline status
- Added safe destructive UX + governance scaffold:
  - Reason-required destructive actions (`clear-signals`, `reset-polls`, provider delete)
  - Confirmation prompts before destructive mutations in Admin UI
  - Admin token scaffold (`ADMIN_TOKEN` + `x-admin-token`) with opt-in enforcement

## MVP build track closure (`e:\Sentient\MVP`)

The **core MVP slice** (schema, RQ poll, n8n client, ingest webhook, vectors, chat, classification, Admin overview/frameworks, slim + full compose, verify/ship scripts) is treated as **closed** for handoff. **Remaining work** and **what is / is not automated-tested** are summarized in **`SENTIENT_MVP_SPEC_GAP.md`** sections **§11 (backlog inventory)** and **§12 (verification inventory)**.

## Next implementation target

1. Replace browser prompts with first-class modal components
2. Apply role gate to any remaining mutation surfaces outside Admin pages
3. Provider health trend sparkline + historical diagnostics view

## Hardening Track - SENTIENT MVP System Audit & Build

### Role and objective

- Role: Principal Full-Stack Engineer
- Objective: Audit current SENTIENT state and implement a production-grade hardening track

### Task 1 - Inventory and audit (must happen first)

1. Perform full codebase inventory before new logic
2. List LLM providers implemented vs stubbed
3. Check `models.py` against required production schema
4. Verify `ENCRYPTION_KEY` and `SECRET_KEY` enforcement flow in `database.py` and `crypto.py`
5. Output a brief "State of the App" summary in chat before proceeding

### Task 2 - Backend and database hardening

#### 1) Architecture backend (pluggability and security)

- Security:
  - Ensure Fernet encryption is used for all stored API keys
  - Ensure `api_key_encrypted` is never returned in JSON responses
  - Use masked previews only (example: `sk-...****`)
- Provider abstraction:
  - Ensure `LLMProvider` base interface is strictly followed
  - Keep provider-agnostic orchestration
- Ingestion logic:
  - Implement connector registry pattern
  - Adding new source types must require zero core ingestion-loop changes

#### 2) Database backend (production schema)

- Update `models.py` and run migrations for:
  - `AuditEvent` table for admin action tracking
  - `token_usage` and `latency_ms` on `ChatMessage` and `Signal`
  - Robust signal fingerprint: `sha256(connector_id + normalized_title)`
  - `retention_days` field on `Connector` for automatic cleanup

#### 3) API core (research engine)

- Manual polling:
  - Finalize `POST /api/connectors/{id}/poll` for RSS and Playwright scraping
- Context search:
  - Use Postgres Full-Text Search across signal titles and bodies
  - Scope by `selected_connector_ids`
- Diagnostics:
  - Ensure `POST /api/connectors/{id}/test` verifies connectivity without persisting signal data

### Task 3 - Testing the brain (Ollama integration)

1. Configure/test local Ollama at `http://localhost:11434`
2. Ensure Fetch Models uses Ollama `/api/tags`
3. Verify chat completion with local model (Llama 3 or Mistral) before cloud providers

### Task 4 - Frontend wiring and design

1. Wire left panel source toggles to `selectedConnectorIds`
2. Render AI responses as rich blocks:
   - Paragraph prose
   - `.scard` statistics components
   - `<table>` inside `.tblock` for comparisons
3. Populate right panel Context tab with signals cited in current AI response
4. Use Geist and Geist Mono strictly via CSS variables

### Task 5 - Final browser validation

1. Start Docker Compose environment
2. Test 1:
   - Add Ollama provider
   - Fetch models
   - Set active model
3. Test 2:
   - Add Reuters RSS connector
   - Add keyword
   - Poll now
   - Verify signals appear
4. Test 3:
   - Ask question in Research
   - Verify AI cites `[1]`-style references
   - Verify cited signals appear in right-panel Context tab
5. Test 4:
   - Verify Admin KPIs (signal counts/errors) update live

### Constraints

- Respond only with valid, clean code
- Do not use LaTeX except formal math
- Adhere strictly to Geist design system

## Hardening track execution log (latest)

Aligned with **`e:\Sentient\MVP`** (this repo’s MVP app, not only `sentient/`):

- **Schema:** `Signal`, `AnalysisFramework`, seeded built-ins `general` / `bpm6`; removed startup `DROP` of those tables; optional **Alembic** baseline (`backend/alembic/`).
- **Queue:** `REDIS_URL` + RQ `ingest` queue (`services/queue.py`, `workers/ingest.py`); **POST /api/connectors/{id}/poll** returns **202** when Redis is configured.
- **n8n:** `services/connectors/n8n_client.py`; workflow docs under `n8n_workflows/`; full compose **`docker-compose.full.yml`** with non-colliding host ports.
- **Ingest:** `POST /api/webhooks/ingest-complete` with `X-Ingest-Secret`, dedup fingerprint, keyword gate, **persist Signal**, optional **Qdrant** upsert via Ollama embeddings.
- **Chat:** RAG-style `respond_with_signals` (embed + Qdrant search + LLM, keyword fallback if vectors unavailable).
- **Classification:** `services/classification.py`, `/api/signals/*`, batch classify; Admin **Frameworks** tab; **Signals** page + nav.
- **Admin:** Overview KPIs for signals / 24h / unclassified; **Clear signals** (modal + reason); poll queue notice on Sources tab.
- **Docs:** Root `README.md` + `.env.example` describe slim vs full stack.

Verification: `npm run build` in `frontend/`; **`scripts/verify-mvp-slim-stack.ps1`** (optional **`-CheckWeb`**, **`-FullChain`**); **`scripts/ship-mvp-slim.ps1`** or **`touchless-provision-mvp-n8n.ps1`** for RSS+n8n path; **`scripts/smoke-full-stack.ps1`** for `docker-compose.full.yml` HTTP smoke (webhook + poll). No repo-hosted **pytest** / **Playwright E2E** for the MVP app yet — see **`SENTIENT_MVP_SPEC_GAP.md` §12**.
