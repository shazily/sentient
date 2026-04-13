SENTIENT is a **research workspace** where you bring your own signals—RSS, REST APIs, open data, and curated scrapes—into a single retrieval scope. The assistant answers **only from what your operators ingested and matched**, then surfaces **citations and lineage** so analysts, compliance teams, and domain experts can trust the thread.

This post is the product story at a glance: what we built, who it is for, the features that matter today, and where we are headed.

---

## The problem we solve

Generic chatbots happily blend training data, memorized facts, and the open web. That is fine for brainstorming; it is risky when your question depends on **your** embargoed feeds, regulatory filings, internal research memos, or a narrow slice of the public internet you deliberately monitor.

SENTIENT inverts the default: **retrieval-first, cite-what-you-ingested**. You define connectors, keywords, and poll cadence. The model composes answers from **signals** stored under your deployment, with structured exports when you need an audit trail.

---

## Who SENTIENT is for

- **Policy and markets desks** tracking trusted wires, central banks, and data portals without copy-pasting URLs into a generic chat window.
- **OSINT and competitive intelligence** teams that need repeatable sourcing, not one-off web search summaries.
- **Engineering and data platform owners** who must keep inference inside a known perimeter and document which documents influenced a conclusion.
- **Researchers and students** learning to work with primary sources instead of anonymous blog synthesis—especially when paired with instructor-curated feeds.

If your success metric is “the model sounded smart,” SENTIENT is the wrong tool. If your metric is **“every claim ties back to a stored artifact we control,”** you are in the right place.

---

## Core features (today)

| Capability | Why it matters |
|-------------|----------------|
| **Connectors** | Ingest RSS, REST, open data, and targeted pages on a schedule you control. |
| **Keyword + vector retrieval** | Match user questions to the right signals without dumping the whole corpus into context. |
| **Grounded chat** | Answers reference retrieved items; exports preserve lineage for review. |
| **Session export** | JSON lineage, CSV of signals used, and Markdown summaries for downstream systems. |
| **Access + invites** | Invitation-only signup when you need a gate; operators approve access requests from Setup. |
| **Premium-ready model choice** | Paid workspaces can prefer specific chat models where the deployment enables it. |

The public **Research** surface is the demo lane: anonymous scope for exploration, with premium affordances gated where your policy requires it.

---

## Roadmap themes (not a promise date—an intent)

1. **Deeper sovereignty controls** — clearer data residency hooks, retention policies per connector, and operator-only diagnostics.
2. **Richer classification** — frameworks beyond “general” tagging (we ship BPM6-oriented scaffolding for external-sector style work).
3. **Workflow bridges** — tighter handoffs to automation (for example n8n) so ingestion, alerting, and human review share one graph of provenance.
4. **Collaboration** — shared workspaces, role-based visibility on connectors, and annotated threads for team review.

We ship incrementally; the architecture favors **small, auditable surfaces** over magic.

---

## How to evaluate us

1. Connect a feed you already trust. Poll it.  
2. Ask a question that only that feed can answer.  
3. Open **Context** on the right rail and confirm the assistant is citing **your** rows—not a generic web snippet.  
4. Export the session and attach it to your ticket, memo, or compliance packet.

If that loop feels natural, SENTIENT is doing its job.

---

## Closing

We are building for teams who cannot pretend the open web is a safe stand-in for their sources. **Request access** if you want an invite-only workspace, follow this **Blog** for release notes and longer-form thinking, and use **Setup** (for operators) to keep models and connectors aligned with how your organization actually works.

Welcome aboard.
