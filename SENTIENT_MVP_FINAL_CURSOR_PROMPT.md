# SENTIENT MVP — Complete Build Prompt
# Paste this entire file into a clean Cursor workspace with zero prior context.
# Read every word before writing one line of code.

---

## What this is

SENTIENT is a general-purpose intelligence research platform. Anyone can use it —
journalists, researchers, financial analysts, policy teams, government departments,
enterprises. It is not built for a specific domain. The user defines what they want
to track, what sources they want to watch, and what questions they want to ask.

Three jobs:
1. Connect to any data source the user configures (RSS, web scraper, REST API, open data, PDF)
2. Filter and store signals that match the user's topics
3. Let the user ask questions across those signals using whatever LLM they configure

Designed for three deployment modes — the architecture must support all three from day one:
- Cloud SaaS (you host it, users subscribe)
- Self-hosted Docker (enterprise/government runs it on their own servers)
- Air-gapped (fully offline, Ollama only, zero outbound connections)

---

## Two non-negotiable architectural rules

### 1. The LLM is fully pluggable — no provider is hardcoded

```python
# services/llm/base.py
from abc import ABC, abstractmethod

class LLMProvider(ABC):
    @abstractmethod
    async def complete(self, system: str, user: str) -> str:
        pass

    @abstractmethod
    async def list_models(self) -> list[str]:
        pass
```

Implement four providers:
- `services/llm/openai_provider.py`   — OpenAI + any OpenAI-compatible endpoint
- `services/llm/anthropic_provider.py`
- `services/llm/gemini_provider.py`
- `services/llm/ollama_provider.py`   — local Ollama (required for self-hosted/air-gapped)

Active provider loaded from database config at request time. If none configured:
`{"error": "No LLM provider configured. Go to Admin → Models to set one up."}`
Never crash. Never fake a response.

### 2. Sources are fully pluggable via the Connector Registry

Every data source is a database record. Adding a new source = adding a connector row.
No new Python files required.

Five connector types: `rss` | `rest_api` | `open_data` | `scraper` | `upload`

---

## Tech stack

**Backend:**
- Python 3.11+
- FastAPI
- SQLModel + PostgreSQL (asyncpg driver)
- `httpx` — async HTTP for all external calls
- `feedparser` — RSS ingestion
- `playwright` — web scraping (installed in container, no Browserless needed)
- `rq` (Redis Queue) — background jobs. NOT Celery — overkill at this stage.
- `qdrant-client` — vector storage
- `cryptography` — Fernet encryption for API keys at rest
- `python-dotenv`

**Queue: Redis (Docker, not cloud)**
Redis runs as a Docker container. One line. Persistent. No cloud dependency.
Fully self-hostable.

**Execution: n8n (Docker)**
n8n is the execution engine for all five connector types.
FastAPI does NOT fetch data directly. FastAPI enqueues jobs. Workers trigger n8n.
n8n does the fetching and calls FastAPI back when done.

**Storage:**
- PostgreSQL — connectors, signals, sessions, config
- Qdrant — vectors for semantic search (Docker container, not cloud)
- Both run in Docker. Zero cloud dependency.

**LLM + Embeddings:**
- Ollama (Docker, GPU passthrough if available)
- For embeddings: `ollama pull nomic-embed-text` — runs inside existing Ollama container
- No separate embedding service needed

**Frontend:**
- React 18 + Vite + TypeScript
- No UI component library — plain CSS with variables
- `react-router-dom`, `swr`

---

## Port coexistence (discovery — read before `docker compose up`)

The Sentient monorepo may run **multiple** Docker stacks at once. Defaults in an earlier draft of this spec (`5432`, `6379`, `6333`, `5678`, `11434`, `8000`, `5173`) **collide** with stacks already defined under `e:\Sentient`.

**Already reserved on the host (do not reuse for the MVP full-stack spec without changing `.env`):**

| Host port / pattern | Where it is defined | Service |
|--------------------|---------------------|---------|
| **55435** | `MVP/docker-compose.yml` | MVP slim Postgres (custom internal port) |
| **3066** | `MVP/docker-compose.yml` | MVP slim API → container `8000` |
| **5174** | `MVP/docker-compose.yml` | MVP slim web (nginx) |
| **3077** | `sentient/docker-compose.yml`, `sentient/infrastructure/docker-compose*.yml` | Main Sentient Agent API |
| **5432** | `sentient/infrastructure/docker-compose.yml`, `sentient/infrastructure/docker-compose.prod.yml`, default `sentient/docker-compose.yml` | Main Sentient Postgres |
| **6379** | Same + `sentient/docker-compose.yml` | Redis |
| **6333** | Same | Qdrant |
| **5678** | `sentient/infrastructure/docker-compose*.yml` | n8n |
| **11434** | Same | Ollama (in-stack) |
| **5050** | `sentient/infrastructure/docker-compose.yml` (profile `dev`) | pgAdmin |

**MVP full-stack (this spec) — default publish ports chosen to avoid the above:**

| Purpose | Host (default) | Container internal | Env override |
|---------|----------------|----------------------|--------------|
| Postgres | **55436** | `5432` | `MVP_POSTGRES_PUBLISH_PORT` |
| Redis | **6380** | `6379` | `MVP_REDIS_PUBLISH_PORT` |
| Qdrant | **6334** | `6333` | `MVP_QDRANT_PUBLISH_PORT` |
| n8n | **5679** | `5678` | `MVP_N8N_PUBLISH_PORT` |
| Ollama | **11435** | `11434` | `MVP_OLLAMA_PUBLISH_PORT` |
| API (FastAPI) | **3080** | `8000` | `MVP_API_PUBLISH_PORT` |
| Web (nginx) | **5175** | `80` | `MVP_WEB_PUBLISH_PORT` |

**Inside Docker networks**, services still talk on **standard container ports** (`db:5432`, `redis:6379`, `n8n:5678`, etc.). Only **host** `ports:` mappings change. n8n HTTP Request nodes that call the API from **inside** the compose project should use **`http://api:8000`** (not `localhost`).

**Optional:** skip the bundled **Ollama** service and set `OLLAMA_URL=http://host.docker.internal:11434` to reuse the host or **main Sentient** Ollama on **11434** — then remove or stop the `ollama` service in this compose file to avoid publishing **11435** at all.

**Second copy of this stack:** set a different `COMPOSE_PROJECT_NAME` and bump **all** `MVP_*_PUBLISH_PORT` values in `.env`.

---

## Docker Compose (7 services — no more, no less)

Host publish ports use the **MVP\_\*** defaults from the coexistence table. Internal URLs (`REDIS_URL`, `DATABASE_URL` hostnames) stay on Docker DNS service names.

```yaml
version: "3.9"

name: sentient-mvp-full

volumes:
  postgres_data:
  redis_data:
  n8n_data:
  qdrant_data:
  ollama_data:

networks:
  mvp_stack_net:
    driver: bridge

services:

  db:
    image: postgres:16-alpine
    environment:
      POSTGRES_DB: sentient
      POSTGRES_USER: sentient
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD}
    volumes: ["postgres_data:/var/lib/postgresql/data"]
    ports: ["${MVP_POSTGRES_PUBLISH_PORT:-55436}:5432"]
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U sentient -d sentient"]
      interval: 10s
      retries: 5
    networks: [mvp_stack_net]

  redis:
    image: redis:7-alpine
    volumes: ["redis_data:/data"]
    command: redis-server --appendonly yes
    ports: ["${MVP_REDIS_PUBLISH_PORT:-6380}:6379"]
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 10s
      retries: 5
    networks: [mvp_stack_net]

  n8n:
    image: n8nio/n8n
    ports: ["${MVP_N8N_PUBLISH_PORT:-5679}:5678"]
    volumes: ["n8n_data:/home/node/.n8n"]
    environment:
      - N8N_BASIC_AUTH_ACTIVE=true
      - N8N_BASIC_AUTH_USER=${N8N_USER}
      - N8N_BASIC_AUTH_PASSWORD=${N8N_PASSWORD}
      - WEBHOOK_URL=http://localhost:${MVP_N8N_PUBLISH_PORT:-5679}
    depends_on: [db]
    networks: [mvp_stack_net]

  qdrant:
    image: qdrant/qdrant:latest
    ports: ["${MVP_QDRANT_PUBLISH_PORT:-6334}:6333"]
    volumes: ["qdrant_data:/qdrant/storage"]
    networks: [mvp_stack_net]

  ollama:
    image: ollama/ollama
    ports: ["${MVP_OLLAMA_PUBLISH_PORT:-11435}:11434"]
    volumes: ["ollama_data:/root/.ollama"]
    deploy:
      resources:
        reservations:
          devices:
            - driver: nvidia
              count: all
              capabilities: [gpu]
    networks: [mvp_stack_net]

  api:
    build: ./backend
    ports: ["${MVP_API_PUBLISH_PORT:-3080}:8000"]
    environment:
      DATABASE_URL: postgresql+asyncpg://sentient:${POSTGRES_PASSWORD}@db:5432/sentient
      REDIS_URL: redis://redis:6379/0
      QDRANT_URL: http://qdrant:6333
      OLLAMA_URL: ${OLLAMA_URL:-http://ollama:11434}
      N8N_URL: http://n8n:5678
      N8N_WEBHOOK_RSS: http://n8n:5678/webhook/rss-ingest
      N8N_WEBHOOK_REST: http://n8n:5678/webhook/rest-ingest
      N8N_WEBHOOK_OPENDATA: http://n8n:5678/webhook/opendata-ingest
      N8N_WEBHOOK_SCRAPER: http://n8n:5678/webhook/scraper-ingest
      N8N_WEBHOOK_UPLOAD: http://n8n:5678/webhook/upload-ingest
      FRONTEND_URL: ${FRONTEND_URL:-http://localhost:5175}
      ENCRYPTION_KEY: ${ENCRYPTION_KEY}
      INGEST_WEBHOOK_SECRET: ${INGEST_WEBHOOK_SECRET}
    depends_on:
      db: {condition: service_healthy}
      redis: {condition: service_healthy}
    command: uvicorn main:app --host 0.0.0.0 --port 8000 --reload
    networks: [mvp_stack_net]

  worker:
    build: ./backend
    environment:
      DATABASE_URL: postgresql+asyncpg://sentient:${POSTGRES_PASSWORD}@db:5432/sentient
      REDIS_URL: redis://redis:6379/0
      N8N_URL: http://n8n:5678
      N8N_WEBHOOK_RSS: http://n8n:5678/webhook/rss-ingest
      N8N_WEBHOOK_REST: http://n8n:5678/webhook/rest-ingest
      N8N_WEBHOOK_OPENDATA: http://n8n:5678/webhook/opendata-ingest
      N8N_WEBHOOK_SCRAPER: http://n8n:5678/webhook/scraper-ingest
      N8N_WEBHOOK_UPLOAD: http://n8n:5678/webhook/upload-ingest
      ENCRYPTION_KEY: ${ENCRYPTION_KEY}
    depends_on:
      db: {condition: service_healthy}
      redis: {condition: service_healthy}
    command: rq worker ingest --url redis://redis:6379/0
    networks: [mvp_stack_net]

  web:
    build: ./frontend
    ports: ["${MVP_WEB_PUBLISH_PORT:-5175}:80"]
    depends_on: [api]
    networks: [mvp_stack_net]
```

---

## .env.example (copy to .env, fill in values, never commit .env)

```
# Database
POSTGRES_PASSWORD=change_me_strong_password

# Encryption — generate with: python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"
ENCRYPTION_KEY=change_me_generate_with_fernet

# n8n
N8N_USER=admin
N8N_PASSWORD=change_me

# Security
INGEST_WEBHOOK_SECRET=change_me_random_32_chars
SECRET_KEY=change_me_random_32_chars

# --- Host publish ports (avoid collisions with other Sentient / MVP stacks; see "Port coexistence") ---
# MVP_POSTGRES_PUBLISH_PORT=55436
# MVP_REDIS_PUBLISH_PORT=6380
# MVP_QDRANT_PUBLISH_PORT=6334
# MVP_N8N_PUBLISH_PORT=5679
# MVP_OLLAMA_PUBLISH_PORT=11435
# MVP_API_PUBLISH_PORT=3080
# MVP_WEB_PUBLISH_PORT=5175

# CORS / browser origin for the static web container
FRONTEND_URL=http://localhost:5175

# Reuse host or main-stack Ollama instead of bundled ollama service (optional)
# OLLAMA_URL=http://host.docker.internal:11434
```

---

## Database schema (7 tables)

```python
# models.py

from sqlmodel import SQLModel, Field
from typing import Optional
from datetime import datetime
import uuid

def uid(): return str(uuid.uuid4())
def now(): return datetime.utcnow()

class LLMProviderConfig(SQLModel, table=True):
    id: str = Field(default_factory=uid, primary_key=True)
    name: str
    provider_type: str        # openai | anthropic | gemini | ollama | openai_compatible
    base_url: Optional[str]   # required for ollama / openai_compatible
    api_key_encrypted: Optional[str]   # Fernet-encrypted, None for Ollama
    active_model: Optional[str]
    is_active: bool = False
    created_at: datetime = Field(default_factory=now)
    updated_at: datetime = Field(default_factory=now)

class Connector(SQLModel, table=True):
    id: str = Field(default_factory=uid, primary_key=True)
    name: str
    connector_type: str       # rss | rest_api | open_data | scraper | upload
    endpoint: str
    auth_type: str = "none"   # none | api_key | bearer | basic
    auth_config_encrypted: Optional[str]  # Fernet-encrypted JSON
    poll_interval_minutes: int = 60       # 0 = manual only
    scraper_config: str = "{}"            # JSON: CSS selectors for scraper type
    output_mapping: str = "{}"            # JSON: field mapping for REST/OpenData
    enabled: bool = True
    last_polled_at: Optional[datetime]
    last_poll_status: Optional[str]       # ok | error | partial
    last_poll_message: Optional[str]
    created_at: datetime = Field(default_factory=now)

class Keyword(SQLModel, table=True):
    id: str = Field(default_factory=uid, primary_key=True)
    connector_id: str = Field(foreign_key="connector.id")
    term: str
    created_at: datetime = Field(default_factory=now)

class Signal(SQLModel, table=True):
    id: str = Field(default_factory=uid, primary_key=True)
    connector_id: str = Field(foreign_key="connector.id")
    title: str
    body: str
    url: Optional[str]
    author: Optional[str]
    published_at: Optional[datetime]
    fetched_at: datetime = Field(default_factory=now)
    matched_keywords: str = "[]"          # JSON list
    classification_code: Optional[str]
    classification_label: Optional[str]
    classification_framework: str = "general"
    confidence: Optional[str]             # high | medium | low
    reasoning: Optional[str]
    classified: bool = False
    classified_at: Optional[datetime]
    classified_by_model: Optional[str]
    fingerprint: str = Field(index=True)  # sha256(connector_id + url_or_title)
    qdrant_synced: bool = False

class AnalysisFramework(SQLModel, table=True):
    id: str = Field(default_factory=uid, primary_key=True)
    name: str
    description: str = ""
    system_prompt: str
    is_active: bool = False
    is_builtin: bool = False
    created_at: datetime = Field(default_factory=now)

class ChatSession(SQLModel, table=True):
    id: str = Field(default_factory=uid, primary_key=True)
    title: str = "New session"
    created_at: datetime = Field(default_factory=now)
    updated_at: datetime = Field(default_factory=now)

class ChatMessage(SQLModel, table=True):
    id: str = Field(default_factory=uid, primary_key=True)
    session_id: str = Field(foreign_key="chatsession.id")
    role: str                             # user | assistant
    content: str
    signal_ids_used: str = "[]"           # JSON list
    connector_ids_used: str = "[]"        # JSON list
    model_used: Optional[str]
    created_at: datetime = Field(default_factory=now)
```

Seed two built-in frameworks on startup:
- `general`: "Identify the main topic, sentiment, and key entities in this text."
- `bpm6`: full BPM6 classification prompt with code list

---

## File structure

```
sentient-mvp/
  backend/
    main.py                     # FastAPI app, startup, router registration
    models.py                   # all SQLModel table definitions
    database.py                 # async engine, get_session dependency
    crypto.py                   # Fernet encrypt/decrypt helpers
    routes/
      admin_providers.py        # LLM provider CRUD + model fetch
      admin_frameworks.py       # framework CRUD
      admin_system.py           # health, stats
      connectors.py             # connector CRUD + poll (returns 202)
      signals.py                # signal list, detail, classify
      chat.py                   # session + message endpoints
      webhooks.py               # POST /api/webhooks/ingest-complete
    services/
      llm/
        base.py                 # abstract LLMProvider
        openai_provider.py
        anthropic_provider.py
        gemini_provider.py
        ollama_provider.py
        factory.py              # load_active_provider() -> LLMProvider
      connectors/
        n8n_client.py           # trigger_workflow() — calls n8n webhook directly
      queue.py                  # Redis connection + rq Queue setup
      ingestion.py              # ingest_complete() — dedup, save, embed, Qdrant
      embeddings.py             # get_embedding() via Ollama nomic-embed-text
      classification.py         # classify_signal() via active LLM + framework
      chat_service.py           # answer() — Qdrant search + Ollama synthesis
    workers/
      ingest.py                 # rq worker function: load connector, trigger n8n
    alembic/                    # migrations
    requirements.txt
  frontend/
    src/
      App.tsx
      pages/
        Research.tsx            # default route /
        Signals.tsx             # /signals
        Connectors.tsx          # /connectors
        Admin.tsx               # /admin
      components/
        ConnectorCard.tsx
        SignalRow.tsx
        ChatMessage.tsx
        ModelSelector.tsx
      hooks/
        useConnectors.ts
        useSignals.ts
        useChat.ts
        useAdmin.ts
      api.ts                    # all fetch calls — one file
      types.ts                  # TypeScript types
    vite.config.ts              # dev: proxy /api → MVP full-stack API host port (default 3080) or service `api:8000` in Docker
    package.json
  docker-compose.yml
  .env.example
  README.md                     # 3 commands to run: docker compose up, ollama pulls
```

---

## API routes

### Phase 1: LLM provider management

```
GET    /api/admin/providers
POST   /api/admin/providers
PATCH  /api/admin/providers/{id}
DELETE /api/admin/providers/{id}
POST   /api/admin/providers/{id}/activate
POST   /api/admin/providers/{id}/models    # calls provider, returns model list
```

Models endpoint per provider:
- OpenAI: `GET https://api.openai.com/v1/models` — filter to gpt- models
- Anthropic: return hardcoded list (no models endpoint)
- Gemini: `GET https://generativelanguage.googleapis.com/v1/models`
- Ollama: `GET {base_url}/api/tags` — extract model names from response
- OpenAI-compatible: `GET {base_url}/v1/models`

On failure: `{"models": [], "error": "Could not reach provider: ..."}` — never 500.

API key security:
- Encrypt before storage: `Fernet(ENCRYPTION_KEY).encrypt(key.encode())`
- NEVER return key material in any GET response
- Display only: `{"api_key_preview": "sk-...xxxx"}` (last 4 chars)

### Phase 2: Connector management

```
GET    /api/connectors
POST   /api/connectors
PATCH  /api/connectors/{id}
DELETE /api/connectors/{id}
POST   /api/connectors/{id}/keywords
DELETE /api/connectors/{id}/keywords/{kw_id}
GET    /api/connectors/{id}/keywords
POST   /api/connectors/{id}/poll         # enqueues job, returns 202 immediately
GET    /api/connectors/{id}/status
```

The poll endpoint:
```python
@router.post("/connectors/{id}/poll", status_code=202)
async def poll(id: str, db: Session = Depends(get_db)):
    connector = get_connector_or_404(id, db)
    job = ingest_queue.enqueue("workers.ingest.run_poll", connector.id)
    return {"job_id": job.id, "status": "queued"}
```

### Phase 3: n8n triggers (the worker function)

```python
# workers/ingest.py
def run_poll(connector_id: str):
    """Runs in rq worker process. Triggers appropriate n8n workflow."""
    connector = load_connector_sync(connector_id)  # sync DB session in worker
    result = trigger_n8n_workflow(connector)
    update_connector_poll_status(connector_id, result)
```

```python
# services/connectors/n8n_client.py
WEBHOOK_MAP = {
    "rss":       os.getenv("N8N_WEBHOOK_RSS"),
    "rest_api":  os.getenv("N8N_WEBHOOK_REST"),
    "open_data": os.getenv("N8N_WEBHOOK_OPENDATA"),
    "scraper":   os.getenv("N8N_WEBHOOK_SCRAPER"),
    "upload":    os.getenv("N8N_WEBHOOK_UPLOAD"),
}

async def trigger_workflow(connector: Connector) -> dict:
    url = WEBHOOK_MAP[connector.connector_type]
    async with httpx.AsyncClient(timeout=10) as client:
        r = await client.post(url, json=connector.model_dump())
        r.raise_for_status()
        return r.json()
```

This IS the MCP server. It is 8 lines. Do not build anything else for this purpose.

### Phase 4: n8n webhook back to FastAPI

```python
# routes/webhooks.py
@router.post("/api/webhooks/ingest-complete")
async def ingest_complete(payload: IngestPayload, db: Session = Depends(get_db)):
    # 1. Verify secret header
    if request.headers.get("X-Ingest-Secret") != os.getenv("INGEST_WEBHOOK_SECRET"):
        raise HTTPException(403)

    # 2. Dedup
    fingerprint = sha256(f"{payload.connector_id}{payload.url or payload.title}")
    if db.query(Signal).filter_by(fingerprint=fingerprint).first():
        return {"status": "duplicate"}

    # 3. Keyword filter
    keywords = db.query(Keyword).filter_by(connector_id=payload.connector_id).all()
    matched = []
    if keywords:
        text_lower = (payload.title + " " + payload.body).lower()
        matched = [k.term for k in keywords if k.term.lower() in text_lower]
        if not matched:
            return {"status": "no_keyword_match"}

    # 4. Save to Postgres
    signal = Signal(
        connector_id=payload.connector_id,
        title=payload.title,
        body=payload.body,
        url=payload.url,
        fingerprint=fingerprint,
        matched_keywords=json.dumps(matched),
    )
    db.add(signal); db.commit(); db.refresh(signal)

    # 5. Generate embedding + save to Qdrant
    await embed_and_store(signal)

    return {"status": "ok", "signal_id": signal.id}
```

### Phase 5: Embeddings + Qdrant

```python
# services/embeddings.py
async def get_embedding(text: str) -> list[float]:
    async with httpx.AsyncClient(timeout=30) as client:
        r = await client.post(
            f"{os.getenv('OLLAMA_URL')}/api/embeddings",
            json={"model": "nomic-embed-text", "prompt": text}
        )
        return r.json()["embedding"]

async def embed_and_store(signal: Signal):
    vector = await get_embedding(signal.title + " " + signal.body[:500])
    await qdrant_client.upsert(
        collection_name="signals",
        points=[PointStruct(
            id=signal.id,
            vector=vector,
            payload={
                "signal_id": signal.id,
                "connector_id": signal.connector_id,
                "title": signal.title,
                "body": signal.body[:1000],
            }
        )]
    )
```

Create Qdrant collection on startup if it doesn't exist:
```python
await qdrant_client.recreate_collection(
    collection_name="signals",
    vectors_config=VectorParams(size=768, distance=Distance.COSINE)
    # nomic-embed-text produces 768-dimensional vectors
)
```

### Phase 6: Classification

```
POST   /api/signals/{id}/classify
POST   /api/classify/batch
POST   /api/classify/text
GET    /api/signals
GET    /api/signals/{id}
```

Classification prompt (inject active framework's system_prompt):
```
{framework.system_prompt}

Classify the following. Respond ONLY with valid JSON, no markdown:
{"code": "...", "label": "...", "confidence": "high|medium|low", "reasoning": "one sentence"}

Title: {signal.title}
Body: {signal.body[:600]}
```

On LLM failure: set `classified=True`, `code="UNCLASSIFIED"`, `confidence="low"` —
never leave it retrying forever.

### Phase 7: Chat

```
POST   /api/chat/sessions
GET    /api/chat/sessions
GET    /api/chat/sessions/{id}
DELETE /api/chat/sessions/{id}
POST   /api/chat/sessions/{id}/messages
```

Chat message handler:
```python
async def answer(message: str, connector_ids: list[str] = None) -> ChatResponse:
    # 1. Embed question
    q_vector = await get_embedding(message)

    # 2. Search Qdrant (optionally filtered by connector_ids)
    filter_ = None
    if connector_ids:
        filter_ = Filter(must=[
            FieldCondition(key="connector_id", match=MatchAny(any=connector_ids))
        ])
    results = await qdrant_client.search(
        collection_name="signals",
        query_vector=q_vector,
        query_filter=filter_,
        limit=8
    )

    if not results:
        return ChatResponse(
            content="No relevant signals found in your selected sources. "
                    "Try polling your sources or adjusting your keywords.",
            signal_ids_used=[]
        )

    # 3. Build context from results
    context = "\n\n".join([
        f"[{i+1}] {r.payload['title']}\n{r.payload['body']}"
        for i, r in enumerate(results)
    ])

    # 4. Call active LLM
    system = (
        "You are an intelligence research assistant. "
        "Answer using ONLY the sources provided. "
        "Cite sources by number [1], [2], etc. "
        "If the sources don't contain the answer, say so clearly. "
        "Never invent facts or sources."
    )
    user = f"Sources:\n{context}\n\nQuestion: {message}"
    response = await active_provider.complete(system, user)

    return ChatResponse(
        content=response,
        signal_ids_used=[r.payload["signal_id"] for r in results]
    )
```

---

## The five n8n workflows

Build these in n8n UI after Docker Compose is running. Each is webhook-triggered.

**Workflow 1: RSS** (build first — verify pattern end-to-end)
```
Webhook (POST) →
RSS Feed Read (url from {{$json.endpoint}}) →
Code node (map entries to {title, body, url, published_at}) →
HTTP Request (POST /api/webhooks/ingest-complete, header X-Ingest-Secret)
```

**Workflow 2: REST API**
```
Webhook (POST) →
HTTP Request (GET {{$json.endpoint}}, auth headers from {{$json.auth_config}}) →
Code node (apply {{$json.output_mapping}} to normalise fields) →
HTTP Request (POST /api/webhooks/ingest-complete)
```

**Workflow 3: OpenData JSON** — identical to Workflow 2, share the template.

**Workflow 4: Web Scraper**
```
Webhook (POST) →
HTTP Request (GET {{$json.endpoint}}) →
Code node (extract via CSS selectors from {{$json.scraper_config}}) →
Ollama node (clean extracted HTML to readable text) →
HTTP Request (POST /api/webhooks/ingest-complete)
```

**Workflow 5: PDF Upload**
```
Webhook (POST with file path) →
Read Binary File ({{$json.file_path}}) →
Extract from PDF (n8n built-in) →
Code node (chunk text into ~500 char segments, one Signal per chunk) →
HTTP Request (POST /api/webhooks/ingest-complete) [loop]
```

---

## Frontend: four screens

### Design system (apply consistently across all screens)

```css
:root {
  --s0: #ffffff;         /* cards, inputs */
  --s1: #f8f7f6;         /* page background */
  --s2: #f0ede9;         /* hover surfaces */
  --t1: #111110;         /* primary text */
  --t2: #52504d;         /* secondary text */
  --t3: #9a9690;         /* labels, metadata */
  --a:  #c17d2e;         /* single accent — amber. Used sparingly. */
  --a-bg: rgba(193,125,46,0.08);
  --a-bd: rgba(193,125,46,0.20);
  --green: #1e9e6e;
  --red:   #c0433a;
  --blue:  #2e74c1;
  --shadow: 0 1px 3px rgba(0,0,0,0.06), 0 1px 2px rgba(0,0,0,0.04);
  --r1: 6px; --r2: 10px; --r3: 16px;
}
/* Font: Geist (text) + Geist Mono (numbers, badges, labels) */
/* Import from Google Fonts — do not use Inter or system-ui */
```

Design rules:
- Accent (#c17d2e) appears in 4 places only: active nav, active toggle, send button, active pills
- One shadow only — on cards and inputs only
- All metadata/numbers/codes in Geist Mono
- Borders: `1px solid rgba(0,0,0,0.07)` default, `rgba(0,0,0,0.12)` on hover
- Send button: `background: #111` (near-black) — colour is reserved for accent
- Error states are specific ("Connection failed. Check endpoint.") not generic
- Every empty state has suggestions, not just "no data"
- Confidence badges: green/amber/red — consistent across all screens
- Source type badges (RSS/API/WEB) use colour to encode type, not decoration

### Screen 1: Research — default route `/`

Three-column layout. Fixed height. No page scroll — only message area scrolls.

**Left column (256px):** Connector list. Each connector card shows:
- Name, type badge, signal count today, on/off toggle (context scope)
- Expandable: keyword chips (click × remove, type + Enter to add)
- 3 recent signal previews — click injects into chat input
- "Poll now" button — spinner while queuing, shows result pill ("12 new · 3 skipped")
- Error state: red dot + message ("Connection failed")
- Bottom: "+ Add source" → navigates to `/connectors/new`

**Center column (flex):** Chat interface.
- Topbar: context scope bar showing active connectors as toggleable pills
- Empty state: title + 4 suggestion cards (topic-agnostic)
- Messages: user right-aligned bubble, assistant full-width structured response
- Assistant response anatomy (always in this order):
  1. Prose paragraph (2–3 sentences, weight 400)
  2. Optional stat cards row (3 max)
  3. Optional data table in bordered card with CSV download
  4. Source attribution chips (clickable, filters left panel)
- Input bar: textarea + mode buttons (Signals / Fetch live / Report) + Send

**Right column (220px):** Tabs: Context / History / Export

### Screen 2: Signals — `/signals`

Table: date, title (truncated), source badge, matched keywords, classification badge,
confidence badge. Click row → expands full body + reasoning.
Filter bar: source dropdown, keyword text, confidence select, date range, classified/all.
"Classify unclassified" button → triggers batch classify.
Export: CSV of filtered view.

### Screen 3: Connectors — `/connectors`

Grid of connector cards. Each: name, type, keyword count, signal count, last poll,
status. Edit / Delete.
Add connector form (`/connectors/new`):
- Name, type selector
- Endpoint URL
- Auth type → reveals correct fields (masked after save, show last 4 chars only)
- Poll interval dropdown
- Scraper type: CSS selector fields
- REST/OpenData type: output mapping (JSON textarea)
- Keywords section
- "Test connection" button: polls once, shows first 3 results or error

### Screen 4: Admin — `/admin`

Three tabs: **Models · Frameworks · System**

**Models tab:**
- Provider cards. Active = green badge. "Set active" on others.
- Add provider: name, type, base_url (if needed), API key (masked on save)
- After adding: "Fetch models" button → populates dropdown → Save
- Ollama: base_url field shown, no API key field

**Frameworks tab:**
- Built-in: General, BPM6 (cannot delete)
- Custom: add with name + system prompt textarea
- Toggle active framework

**System tab:**
- Health card: DB, Redis, Qdrant, Ollama, n8n status
- "Danger zone": clear all signals (confirm dialog)

---

## Security requirements

1. All stored credentials encrypted with Fernet before DB write
2. `ENCRYPTION_KEY` is env var — app refuses to start without it
3. API keys never returned in GET responses — show `{"api_key_preview": "sk-...xxxx"}`
4. CORS: allow `http://localhost:5175` (MVP full-stack web default) in dev, `FRONTEND_URL` env var in prod, never `*`
5. `INGEST_WEBHOOK_SECRET` header verified on every call to `/api/webhooks/ingest-complete`
6. `.env` in `.gitignore` — committed only `.env.example`

---

## On first run (after docker compose up)

```bash
# From repo root, with compose project name `sentient-mvp-full` (see compose `name:`)

# Pull LLM model (bundled Ollama service)
docker compose exec ollama ollama pull llama3.1:8b

# Pull embedding model
docker compose exec ollama ollama pull nomic-embed-text

# Run DB migrations
docker compose exec api alembic upgrade head
```

---

## What is out of scope — do not build or stub

- MCP server (replaced by 8-line n8n_client.py)
- Browserless container (Playwright runs in the worker container)
- Separate embedding model service (Ollama handles it)
- Vector search beyond Qdrant (Qdrant is sufficient)
- Celery (rq is enough)
- Multi-user authentication (single workspace for MVP)
- Kubernetes / production deployment config
- Scheduled auto-polling (manual poll only for MVP — add APScheduler in v1.1)
- Email / Slack notifications
- PDF visual CSS selector builder (JSON textarea is fine for MVP)

---

## BUILD ORDER — do not deviate

**Step 1 — Redis queue (build this and only this first)**

Create:
- `services/queue.py` — Redis connection + rq Queue
- `workers/ingest.py` — single function: log the connector_id it receives
- Add `worker` service to docker-compose (already in the compose above)
- Modify `POST /connectors/{id}/poll` to enqueue job, return 202

Verify: poll endpoint returns `{"job_id": "...", "status": "queued"}` immediately.
Worker container logs "Received poll job for connector: {id}".
Stop here. Do not proceed until this is confirmed working.

**Step 2 — n8n Workflow 1 (RSS) end to end**
Build the RSS workflow in n8n. Verify: poll → queue → worker → n8n → /api/webhooks/ingest-complete → signal saved in Postgres.

**Step 3 — Qdrant + embeddings**
Verify: RSS signal gets embedded and stored in Qdrant. Check via Qdrant dashboard at **http://localhost:6334/dashboard** (host port; override with `MVP_QDRANT_PUBLISH_PORT` if needed).

**Step 4 — Chat (real, not mocked)**
Verify: ask "what came in today?" and get a response citing the real RSS signal from step 2.

You have a working product at step 4. Steps 5-7 are additive.

**Step 5 — n8n Workflow 2 (REST API)**
**Step 6 — n8n Workflow 4 (Scraper)**
**Step 7 — n8n Workflow 5 (PDF)**
**Step 8 — Frontend**

Frontend is built last, after all API phases work. It only calls endpoints that exist and return real data. No mock data anywhere in the frontend.

---

## Definition of done

A user with no prior knowledge can:

1. Clone repo, copy `.env.example` to `.env`, run `docker compose up`
2. Run the two `ollama pull` commands
3. Open `http://localhost:5175` (or `MVP_WEB_PUBLISH_PORT` if overridden)
4. Admin → Models: add OpenAI key or point to local Ollama, fetch models, activate
5. Connectors: add Reuters RSS URL with keyword "climate", click Poll
6. See signals ingested with keyword badges
7. Click "Classify unclassified" — signals get classification labels
8. Research: ask "what are the key climate stories?" — get cited answer
9. Admin → Frameworks: create custom framework with custom prompt, activate it
10. Re-classify a signal — see new classification applied

All 10 steps work without touching the terminal after the initial setup.
