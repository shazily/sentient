# Backlog — Market analysis (TradingAgents + Alpha Vantage)

**Delivery:** touchless — agent implements, runs tests/builds, and verifies; client does not run manual steps for routine delivery.

**Codex / review:** use this file as the checklist; verify acceptance criteria and run commands in §Verification.

---

## Shipped (baseline)

| Step | Description | Status |
|------|-------------|--------|
| A | Alpha Vantage `NEWS_SENTIMENT` (and peers) as REST templates + query `apikey` auth | **Done** — `GET /api/connectors/templates`, `rest_api_connector`, `factory` query auth |
| B | Economic indicators + commodity templates (GDP, CPI, oil, gold, …) | **Done** — `services/connector_templates.py` |
| C | `tradingagents` optional install, worker `workers.market.run_trading_agents`, sync signal save + Qdrant | **Done** — `requirements-market.txt`, `Dockerfile` 3.12, `services/market_analysis_run.py` |
| D | `POST /api/connectors/{id}/analyse` + RQ queue / sync fallback | **Done** — `routes/connectors.py` |
| E | Research market card + Admin templates | **Done** — `Research.tsx`, `Admin.tsx` |
| F | Chat ticker detection + enqueue / pin recent signal | **Done** — `chat_service.py`, `services/market_chat.py` |

### Architecture note (Docker)

- **TradingAgents** is a **Python library** inside the **existing API/worker image** — no extra container. RQ runs `workers.market.run_trading_agents` in the same worker process as ingest. Stack service count unchanged when enabling market jobs.

---

## Upcoming — prioritized

### 1. Wizard step: Alpha Vantage `apikey` before first poll

**Problem:** REST templates expect `auth_config` `{ "param": "apikey", "value": "…" }`; today users often fix auth only after a failed poll.

**Goal:** In Setup **New source** wizard (or template apply flow), collect Alpha Vantage API key **before** first `poll` / initial ingest when the connector is AV-backed (template id prefix `av_` or endpoint host `alphavantage.co`).

**Acceptance criteria**

- [ ] After choosing an Alpha template (or equivalent REST preset), user enters key once; wizard persists `auth_type: api_key` + encrypted `auth_config` on create.
- [ ] Optional: mask/replace key like other secrets; never echo full key in UI after save.
- [ ] First poll succeeds without opening “edit connector” solely for the key (unless key invalid).
- [ ] If `ALPHA_VANTAGE_API_KEY` is set at **instance** level, wizard may pre-fill or offer “use instance key” only if product policy allows (document choice).

**Likely touch points:** `frontend/src/pages/Admin.tsx` (wizard steps), `backend/routes/connectors.py` (`ConnectorIn`), optional `connector_templates.py` metadata flag `requires_api_key: true`.

---

### 2. RQ job completion → visible assistant line in active Research thread

**Problem:** When analysis is **queued**, the user sees a job id and must re-ask or use **Run analysis** again.

**Goal:** When `workers.market.run_trading_agents` **finishes successfully**, append an **assistant** `ChatMessage` to the **active** session (define “active”: e.g. most recently updated session per `owner_user_id` / `anon_scope`, or session that triggered the job if we store `session_id` on enqueue).

**Acceptance criteria**

- [ ] Enqueue payload includes `session_id` when job is started from chat (and optionally from Research “Run analysis” if a session is known).
- [ ] Worker (or lightweight callback) inserts `ChatMessage` with role `assistant`, concise summary + link to signal id / structured ref.
- [ ] Idempotent: same job must not duplicate assistant rows on retry.
- [ ] Failure path: optional short assistant line with error summary + connector id.
- [ ] Works with `REDIS_URL` + worker profile; document no-op when sync-only (job runs in API thread — message can be appended there immediately).

**Likely touch points:** `services/market_chat.py`, `workers/market.py`, `routes/chat.py` / chat payload, `models.py` (`ChatMessage`), migration if new columns on `ConnectorRun` or job table for `session_id`.

---

### 3. Rich structured market analysis UI (not plain text)

**Problem:** TradingAgents output is **multi-modal structured intelligence** (verdict, scores, charts, tables, debate). Dumping it into `Signal.body` as flat text **does not** meet the analyst UX bar.

**Goal:** One **canonical** presentation in Research when the user runs market analysis (e.g. “analyse NVDA”), with **fixed block order** every time. The same run remains **one `Signal` row** (`classification_framework = market_analysis`) so Qdrant/RAG still merges it with Reuters / World Bank / other signals in one retrieval scope.

**Fixed vertical order (non-negotiable UX)**

1. **Decision hero** — BUY / SELL / HOLD, confidence, **current price**, **model target**, risk level; user grasps conclusion in under two seconds without scrolling.
2. **Analyst signal summary** — horizontal bar chart (or equivalent) for the four agents: Fundamentals, News, Technical, Social — agreement at a glance.
3. **Price chart** — OHLC / daily (source: Alpha Vantage when wired; placeholder until data plumbed from TA/AV pipeline).
4. **Four analyst cards** — Fundamentals, News, Technical, Social; each: short narrative + **inline key metrics**.
5. **Bull / bear debate** — conversation layout (intellectually honest: shows challenge, not only consensus).
6. **Financials table** — key income-statement / AV fundamentals table (truncated quarters + CSV export optional).
7. **Risk card** — Portfolio Manager style: risk level, max position %, stop / horizon, etc.

**Attribution footer:** TradingAgents version, Alpha Vantage, deep/quick model ids (align versions with PyPI, not fictional pins).

**Data / persistence strategy (for implementers)**

- [ ] Introduce a **versioned JSON schema** for market runs (e.g. `market_analysis_v1`) stored alongside the row: options include new `Signal.payload_json` / `analysis_json` column + migration, or typed JSON in `body` with a leading marker + `Content-Type` convention — **pick one** and document in OpenAPI/internal docs.
- [ ] `body` may remain a **plain-text fallback** for grep/admin export; **Research UI reads structured payload first**.
- [ ] Embeddings for RAG: continue to embed a **text digest** derived from structured payload (or summary field) so vector search stays useful.
- [ ] React implementation should **not** `dangerouslySetInnerHTML` untrusted model HTML; **map JSON → components** aligned with design tokens.

**Design reference**

- [ ] Wireframe (structure + key CSS class names): `docs/market-analysis-ui-mockup.html` — expand to full stakeholder styling (Geist, full chart SVG, all four cards, full debate, full table) during implementation; keep **class names** aligned with product HTML where possible (`.wrap`, `.hero`, `.verdict`, `.scores`, `.chart-card`, `.analyst-grid`, `.debate`, `.ftable-card`, `.risk-card`, `.attr`).

**Acceptance criteria**

- [ ] Research message bubble for `market_analysis` renders the **seven blocks** in order; responsive down to mobile width.
- [ ] No reliance on wall-of-text for primary metrics; tables/charts have accessible labels.
- [ ] Single signal per run still powers cross-corpus questions (“NVDA fundamentals vs macro signals”).
- [ ] Snapshot / visual regression optional (Playwright) for one golden ticker path.

---

## Verification (Codex / CI)

```bash
cd backend
set PYTHONPATH=.
python -m unittest discover -s tests -p "test_*.py" -v
```

```bash
docker compose build api
```

```bash
cd frontend && npm run build
```

**Reviewers:** PyPI `tradingagents` is **0.0.x**, Python **≥ 3.12**; published TA stack may use **yfinance** for tools while AV powers REST templates — keep release notes honest in UI copy.

---

## Later / nice-to-have

- [ ] Contract tests for `fetch_rest_api` with mocked Alpha Vantage JSON fixtures.
- [ ] SSE or lightweight polling for job status without full page refresh.
