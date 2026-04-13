# Research portal — product backlog

World-class research UI: discovery, scoping, evidence, synthesis, auditability, and operator velocity. Ordered roughly by impact × feasibility tiers.

---

## P0 — Evidence & trust (ship next)

| ID | Feature | Notes |
|----|---------|--------|
| R-01 | **Citation ↔ source graph** | Every answer sentence links to retrieval rows; hover shows title, URL, connector, time. |
| R-02 | **Retrieval diff between answers** | “What changed in the evidence set?” when the user refines the question. |
| R-03 | **Stale data warnings** | Per-source `fetched_at` / poll age in Context; flag answers if evidence older than N hours. |
| R-04 | **Quote-level grounding** | Model returns offsets or spans mapped to chunk text; reject or mark ungrounded claims. |
| R-05 | **Export answer pack** | PDF/Markdown: question, settings, retrieval list, full answer, timestamps, model id. |

## P1 — Scope & tagging (power user)

| ID | Feature | Notes |
|----|---------|--------|
| R-10 | **Saved scope presets** | Named sets of sources + default tags (e.g. “MENA energy”, “US politics”); one-click recall. |
| R-11 | **Tag groups / hierarchies** | Parent “energy” expands to child tags; OR, OR-NOT boolean builder for previews. |
| R-12 | **Per-tag match counts** | Not only Σ matched: breakdown “`pakistan`: 12 / 200” per term after preview refresh. |
| R-13 | **Optional auto-refresh previews** | After bulk tag apply: staggered or batched preview fetch with progress bar (avoid thundering herd). |
| R-14 | **Tag synonyms & normalisation** | Admin dictionary: “ISIS” ≡ “Islamic State”; dedupe union/intersection UX. |
| R-15 | **Remove tag from one source from rail** | Chip context menu: “Remove from Reuters only” vs current “all in-scope”. |

## P2 — Corpus & time (analyst workflow)

| ID | Feature | Notes |
|----|---------|--------|
| R-20 | **Global date slider** | “Last 24h / 7d / custom” filters retrieval + preview (requires API + index support). |
| R-21 | **Duplicate story detection** | Same URL or high title similarity across connectors; collapse in UI. |
| R-22 | **Entity extraction facet** | Auto-facet people, GPE, orgs from headlines; click to inject as tag or query. |
| R-23 | **Reading list / queue** | Pin articles across sources; sort; open batch “summarise queue”. |
| R-24 | **Compare connectors** | Side-by-side: overlap of headlines, tag coverage, volume timeline. |

## P3 — Chat & synthesis (quality of insight)

| ID | Feature | Notes |
|----|---------|--------|
| R-30 | **Answer modes** | Briefing vs bullet matrix vs timeline vs hypothesis test; mode persists per session. |
| R-31 | **Structured outputs** | JSON schema / table-first for downstream dashboards. |
| R-32 | **Multi-turn plan** | Show internal “sub-questions” or tool plan before long answer (collapsible). |
| R-33 | **Regenerate with constraints** | “Shorter”, “more sources”, “only Reuters”, “exclude topic X”. |
| R-34 | **Side-by-side models** | Same query, two models, diff retrieval if configurable. |

## P4 — Collaboration & governance

| ID | Feature | Notes |
|----|---------|--------|
| R-40 | **Shareable research links** | Read-only URL: scope + tags + last answer snapshot (permissions). |
| R-41 | **Comments on answers** | Team annotations; @mention; optional export. |
| R-42 | **Audit log** | Who changed tags, polled, cleared signals; align with admin audit patterns. |
| R-43 | **Role-based scopes** | Analyst sees subset of connectors; admin defines. |

## P5 — Performance & reliability

| ID | Feature | Notes |
|----|---------|--------|
| R-50 | **Virtualised headline lists** | 500+ item feeds without DOM blow-up. |
| R-51 | **Request debouncing & cancellation** | AbortController on preview refresh; single-flight per connector. |
| R-52 | **Offline / flaky mode** | Queue sends; show cached last retrieval with banner. |
| R-53 | **Worker-side preview cache** | Redis TTL for RSS preview JSON; ETag from upstream. |

## P6 — Onboarding & accessibility

| ID | Feature | Notes |
|----|---------|--------|
| R-60 | **Interactive tour** | First-run: scope dot, tags, snapshot, Context, Ask. |
| R-61 | **Keyboard-first** | Shortcuts: toggle scope, focus composer, cycle sources. |
| R-62 | **WCAG 2.2 AA pass** | Focus order, live regions for async preview/poll, contrast audit. |

---

## Technical enablers (cross-cutting)

- **Unified “research session” object** in API: `{ scope_ids[], tags[], pinned[], time_range, session_id }` for reproducibility.
- **Server-driven match aggregation** endpoint: returns per-tag and Σ counts without N browser fetches.
- **WebSockets or SSE** for poll completion and classification progress.
- **Deterministic retrieval logging** stored per assistant message for compliance replay.

---

## Out of scope (for this doc)

Product positioning, pricing, and non-research surfaces (full admin, n8n authoring) — track elsewhere.

---

*Maintainers: tick items when shipped; link PRs. Re-prioritise quarterly against `SENTIENT_MVP_SPEC_GAP.md`.*
