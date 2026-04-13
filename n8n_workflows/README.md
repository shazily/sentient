# n8n workflows (MVP full stack)

When running [`docker-compose.full.yml`](../docker-compose.full.yml) with Redis + worker + n8n, **Poll now** enqueues `workers.ingest.run_poll`, which POSTs the connector JSON to the webhook for its type (`N8N_WEBHOOK_RSS`, etc.).

**Bundled n8n (optional):** only with **`docker compose ... --profile bundled-n8n`**. The image is **`n8nio/n8n:1.74.0`**. That service receives **`INGEST_WEBHOOK_SECRET`** (same as the API) for the RSS workflow’s **`X-Ingest-Secret`** header.

**Your existing n8n:** do **not** enable the profile. Set **`N8N_WEBHOOK_*`** in `.env` to your real webhook URLs and maintain workflows there (UI, **MCP**, etc.). Edit the HTTP node in **`rss-ingest.json`** (or your copy) so the ingest URL is reachable from **your** n8n — **`http://api:8000`** only works when n8n shares the MVP compose network; otherwise use e.g. **`http://host.docker.internal:3080`** (full stack API host port) or your LAN URL.

## RSS workflow (recommended: import JSON)

1. Start the full stack **with** bundled n8n: `docker compose -f docker-compose.full.yml --env-file .env --profile bundled-n8n up -d --build` (see **`README.md`**).
2. From repo root, run:

   [`scripts/import-n8n-rss-workflow.ps1`](../scripts/import-n8n-rss-workflow.ps1) **`-EnvFile` *path-to-your-env***

   That imports **[`rss-ingest.json`](rss-ingest.json)** into the **bundled** `n8n` container and activates it (`update:workflow --active=true`; no container restart).

If you use **your own n8n**, skip the script; import or recreate the workflow there and fix the ingest **HTTP** URL as above.

3. Open n8n UI at **`http://localhost:5679`** (or your **`MVP_N8N_PUBLISH_PORT`**) if you need to edit the workflow.

**File format:** `rss-ingest.json` is a **JSON array** of one workflow object (`[{ ... }]`) — required by `n8n import:workflow` for this image.

**Manual alternative:** Webhook (**POST**, path **`rss-ingest`**) → **RSS Read** (URL **`={{ $json.body.endpoint }}`**) → **HTTP Request** to **`http://api:8000/api/webhooks/ingest-complete`** with header **`X-Ingest-Secret`** = **`{{ $env.INGEST_WEBHOOK_SECRET }}`** and JSON body per item (see prompt). The checked-in JSON adds a **Summarize** Code node so the webhook response is a small JSON summary.

Repeat for REST/OpenData (`rest-ingest`, `opendata-ingest`), scraper (`scraper-ingest`), and upload (`upload-ingest`) when you need those paths.

## Five workflows (spec §5) — env wiring

| Connector `connector_type` | Env var | Suggested webhook path | How to build / notes |
|----------------------------|---------|-------------------------|----------------------|
| `rss` | `N8N_WEBHOOK_RSS` | `sentient-mvp-rss-ingest` (or `rss-ingest` bundled) | **Touchless:** `scripts/touchless-provision-mvp-n8n.ps1` · JSON: [`rss-ingest.json`](rss-ingest.json) |
| `rest_api` | `N8N_WEBHOOK_REST` | `rest-ingest` | Guide: [`WORKFLOW_REST_OPENDATA.md`](WORKFLOW_REST_OPENDATA.md) (REST branch) |
| `open_data` | `N8N_WEBHOOK_OPENDATA` | `opendata-ingest` | Same guide (OpenData branch) |
| `scraper` | `N8N_WEBHOOK_SCRAPER` | `scraper-ingest` | [`WORKFLOW_SCRAPER.md`](WORKFLOW_SCRAPER.md) |
| `upload` | `N8N_WEBHOOK_UPLOAD` | `upload-ingest` | [`WORKFLOW_PDF.md`](WORKFLOW_PDF.md) |

Each path ends up **POST**ing the connector JSON to n8n, then an **HTTP Request** node should call **`POST /api/webhooks/ingest-complete`** on the MVP API with header **`X-Ingest-Secret`** (static value or `$env.INGEST_WEBHOOK_SECRET` in bundled n8n). From **inside** the slim/full compose network use **`http://api:8000/...`**; from host-only n8n use **`http://host.docker.internal:3066/...`** (adjust port).

## Automated smoke (API + worker + optional n8n)

From repo root, run [`scripts/smoke-full-stack.ps1`](../scripts/smoke-full-stack.ps1). After **`docker compose ... up`**, run **`scripts/import-n8n-rss-workflow.ps1`** once so **poll → n8n → API** can create **`Signal`** rows end-to-end.

If **host port 6334** is already in use, set **`MVP_QDRANT_PUBLISH_PORT`** (e.g. `6339`) before smoke (see **`.env.example`**).

## Reference

Full step-by-step and security notes: [`SENTIENT_MVP_FINAL_CURSOR_PROMPT.md`](../SENTIENT_MVP_FINAL_CURSOR_PROMPT.md) (sections **The five n8n workflows** and **Port coexistence**).
