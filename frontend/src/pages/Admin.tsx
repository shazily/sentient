import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import useSWR, { useSWRConfig } from "swr";
import {
  apiDelete,
  apiGet,
  apiPatch,
  apiPost,
  apiPostWithStatus,
  canPerformAdminMutation,
  canPerformConnectorMutation,
  hasSetupCredential,
  hasUserAccessToken,
} from "../api";
import { UserAdminPanel } from "../components/UserAdminPanel";
import { AccessRequestsAdmin } from "../components/AccessRequestsAdmin";
import { BlogAdminPanel } from "../components/BlogAdminPanel";

const ALL_ADMIN_TABS = ["models", "connectors", "system", "blog", "audit", "users"] as const;
type AdminTab = (typeof ALL_ADMIN_TABS)[number];

function tabFromSearch(searchParams: URLSearchParams): AdminTab {
  const raw = searchParams.get("tab");
  return ALL_ADMIN_TABS.includes(raw as AdminTab) ? (raw as AdminTab) : "models";
}

type Provider = {
  id: string;
  name: string;
  provider_type: string;
  base_url?: string | null;
  active_model?: string;
  is_active: boolean;
  api_key_preview?: string;
  last_model_sync_at?: string | null;
};
type Overview = {
  kpis: {
    connectors_total: number;
    connectors_error: number;
    signals_total?: number;
    signals_last_24h?: number;
    signals_unclassified?: number;
    active_provider: string | null;
    active_model: string | null;
  };
  alerts: { level: string; message: string }[];
};

type AuditEvent = {
  id: string;
  entity_type: string;
  action: string;
  message: string;
  metadata_json?: string;
  created_at: string;
};
type Connector = {
  id: string;
  name: string;
  connector_type: string;
  endpoint: string;
  enabled: boolean;
  created_at?: string | null;
  owner_user_id?: string | null;
};
type ConnectorRun = {
  id: string;
  run_type: string;
  status: string;
  ingested: number;
  skipped_duplicate?: number;
  skipped_no_match?: number;
  error_count: number;
  message: string;
  finished_at: string;
};
type ProviderDiagnosticRun = {
  id: string;
  created_at: string;
  message: string;
  ok: boolean;
  latency_ms: number;
  models_count: number;
  error?: string;
};

type FetchPreviewDraft = {
  ok: boolean;
  error?: string;
  keyword_terms: string[];
  fetched_total: number;
  matched_count: number;
  no_match_count: number;
  items: { title: string; body: string; url?: string | null }[];
};

type InitialPoll = {
  ingested?: number;
  fetched_total?: number;
  errors?: string[];
  skipped_no_match?: number;
} | null;

type CreateConnectorResponse = {
  id: string;
  name: string;
  connector_type?: string;
  initial_poll?: InitialPoll;
};

function connectorNeedsUrl(t: string): boolean {
  return t === "rss" || t === "rest_api" || t === "open_data" || t === "scraper" || t === "market_analysis";
}

function connectorUrlLabel(t: string): string {
  if (t === "rss") return "Feed URL";
  if (t === "scraper") return "Page URL";
  if (t === "market_analysis") return "Ticker symbols (comma-separated)";
  if (t === "rest_api" || t === "open_data") return "API endpoint URL";
  return "URL";
}

function parseAuditMetadata(raw?: string): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") return parsed as Record<string, unknown>;
  } catch {
    // ignore malformed metadata rows
  }
  return {};
}

function stripHtmlToPlain(s: string): string {
  return s.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

const SOURCE_TYPE_OPTIONS: { id: string; title: string; hint: string }[] = [
  { id: "rss", title: "RSS feed", hint: "Syndicated XML or Atom feed URL" },
  { id: "rest_api", title: "REST API", hint: "JSON from an HTTP API" },
  { id: "open_data", title: "Open data", hint: "Public HTTP JSON dataset" },
  { id: "scraper", title: "Web page", hint: "Single page via Playwright" },
  {
    id: "market_analysis",
    title: "Market analysis",
    hint: "TradingAgents pipeline — store tickers in the URL field (e.g. NVDA or NVDA,AAPL). Run from Research.",
  },
  { id: "upload", title: "Upload", hint: "Placeholder until file ingestion exists" },
];

const INVENTORY_TYPE_FILTERS: { id: string; label: string }[] = [
  { id: "all", label: "All" },
  { id: "rss", label: "RSS" },
  { id: "rest_api", label: "REST API" },
  { id: "open_data", label: "Open data" },
  { id: "scraper", label: "Web" },
  { id: "market_analysis", label: "Market" },
  { id: "upload", label: "Upload" },
];

type InventorySort = "newest" | "name_asc" | "name_desc" | "type";

function NewSourceWizard(props: {
  canMutate: boolean;
  showTokenHint: boolean;
  onSuccess: () => void;
}) {
  const { canMutate, showTokenHint, onSuccess } = props;
  const [wizStep, setWizStep] = useState<1 | 2 | 3 | 4>(1);
  const [connName, setConnName] = useState("");
  const [connType, setConnType] = useState("rss");
  const [connUrl, setConnUrl] = useState("");
  const [scraperTitleSel, setScraperTitleSel] = useState("");
  const [scraperBodySel, setScraperBodySel] = useState("");
  const [draftKw, setDraftKw] = useState("");
  const [probeLoading, setProbeLoading] = useState(false);
  const [probeResult, setProbeResult] = useState<FetchPreviewDraft | null>(null);
  const [createLoading, setCreateLoading] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [doneSummary, setDoneSummary] = useState<{
    name: string;
    id: string;
    initial_poll?: InitialPoll;
    probe: FetchPreviewDraft | null;
  } | null>(null);
  const prevWizStepRef = useRef(0);
  const [connOutputMapping, setConnOutputMapping] = useState<Record<string, unknown>>({});
  const [connectorTemplates, setConnectorTemplates] = useState<
    { id: string; name: string; connector_type: string; endpoint: string; output_mapping: Record<string, unknown> }[]
  >([]);

  useEffect(() => {
    void apiGet<{ templates?: { id: string; name: string; connector_type: string; endpoint: string; output_mapping: Record<string, unknown> }[] }>(
      "/api/connectors/templates",
    )
      .then((r) => setConnectorTemplates(Array.isArray(r.templates) ? r.templates : []))
      .catch(() => setConnectorTemplates([]));
  }, []);

  function parseDraftKeywords(): string[] {
    return draftKw
      .split(/[,\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }

  function buildEndpoint(): string {
    const urlTrim = connUrl.trim();
    if (connType === "upload") return "upload://manual";
    return urlTrim;
  }

  function buildScraperConfig(): Record<string, string> {
    const scraper_config: Record<string, string> = {};
    if (connType === "scraper") {
      if (scraperTitleSel.trim()) scraper_config.title_selector = scraperTitleSel.trim();
      if (scraperBodySel.trim()) scraper_config.body_selector = scraperBodySel.trim();
    }
    return scraper_config;
  }

  const runProbe = useCallback(async () => {
    if (!canMutate) return;
    setCreateError(null);
    const urlTrim = connUrl.trim();
    const endpoint = connType === "upload" ? "upload://manual" : urlTrim;
    if (connType === "upload") {
      setProbeResult({
        ok: false,
        error: "Upload sources cannot be probed until file ingestion ships.",
        keyword_terms: [],
        fetched_total: 0,
        matched_count: 0,
        no_match_count: 0,
        items: [],
      });
      return;
    }
    if (connType === "market_analysis") {
      setProbeResult({
        ok: true,
        keyword_terms: [],
        fetched_total: 0,
        matched_count: 0,
        no_match_count: 0,
        items: [],
      });
      return;
    }
    if (connectorNeedsUrl(connType) && !endpoint) {
      setProbeResult(null);
      return;
    }
    const scraper_config: Record<string, string> = {};
    if (connType === "scraper") {
      if (scraperTitleSel.trim()) scraper_config.title_selector = scraperTitleSel.trim();
      if (scraperBodySel.trim()) scraper_config.body_selector = scraperBodySel.trim();
    }
    const terms = draftKw
      .split(/[,\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    setProbeLoading(true);
    try {
      const raw = await apiPost<FetchPreviewDraft | { error?: string }>("/api/connectors/preview-draft", {
        name: connName.trim() || "Draft",
        connector_type: connType,
        endpoint,
        scraper_config,
        output_mapping: connOutputMapping,
        draft_keywords: terms,
        limit: 60,
      });
      if ("ok" in raw) setProbeResult(raw);
      else
        setProbeResult({
          ok: false,
          error: raw.error || "Preview failed",
          keyword_terms: [],
          fetched_total: 0,
          matched_count: 0,
          no_match_count: 0,
          items: [],
        });
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Probe failed";
      setProbeResult({
        ok: false,
        error: msg,
        keyword_terms: [],
        fetched_total: 0,
        matched_count: 0,
        no_match_count: 0,
        items: [],
      });
    } finally {
      setProbeLoading(false);
    }
  }, [canMutate, connType, connUrl, scraperTitleSel, scraperBodySel, draftKw, connName, connOutputMapping]);

  async function submitCreate() {
    if (!canMutate) return;
    setCreateError(null);
    const scraper_config = buildScraperConfig();
    const endpoint = buildEndpoint();
    if (connectorNeedsUrl(connType) && !connUrl.trim()) return;
    setCreateLoading(true);
    try {
      const created = await apiPost<CreateConnectorResponse>("/api/connectors", {
        name: connName.trim() || "Unnamed source",
        endpoint,
        connector_type: connType,
        output_mapping: connOutputMapping,
        scraper_config,
      });
      setDoneSummary({
        name: created.name,
        id: created.id,
        initial_poll: created.initial_poll ?? null,
        probe: probeResult,
      });
      setWizStep(4);
      setConnName("");
      setConnUrl("");
      setScraperTitleSel("");
      setScraperBodySel("");
      setDraftKw("");
      setProbeResult(null);
      setConnOutputMapping({});
      onSuccess();
    } catch (e) {
      setCreateError(e instanceof Error ? e.message : "Could not create source");
    } finally {
      setCreateLoading(false);
    }
  }

  function resetWizard() {
    setWizStep(1);
    setDoneSummary(null);
    setProbeResult(null);
    setCreateError(null);
    setDraftKw("");
    setConnOutputMapping({});
  }

  function stepTitle(s: 1 | 2 | 3 | 4): string {
    if (s === 1) return "Choose source type";
    if (s === 2) return "Connection details";
    if (s === 3) return "Live connection test";
    return "Source added";
  }

  useEffect(() => {
    const prev = prevWizStepRef.current;
    prevWizStepRef.current = wizStep;
    if (wizStep !== 3 || prev === 3) return;
    if (connType === "market_analysis") return;
    void runProbe();
  }, [wizStep, runProbe, connType]);

  const stepLabels: { num: 1 | 2 | 3 | 4; label: string }[] = [
    { num: 1, label: "Type" },
    { num: 2, label: "Connect" },
    { num: 3, label: "Test" },
    { num: 4, label: "Done" },
  ];

  const canAdvanceFrom2 =
    connType === "upload" || !connectorNeedsUrl(connType) || Boolean(connUrl.trim());

  return (
    <section className="admin-panel admin-panel--wizard">
      <div className="admin-panel-hd">
        <span className="panel-kicker">Create</span>
        <h2>New source</h2>
        <nav className="src-wiz-track" aria-label="Wizard progress">
          {stepLabels.map(({ num, label }) => (
            <div
              key={num}
              className={`src-wiz-track__step${wizStep === num ? " src-wiz-track__step--current" : ""}${
                wizStep > num ? " src-wiz-track__step--done" : ""
              }`}
            >
              <span className="src-wiz-track__dot" aria-hidden="true">
                {wizStep > num ? "✓" : num}
              </span>
              <span className="src-wiz-track__lbl">{label}</span>
            </div>
          ))}
        </nav>
        <p className="src-wiz-sub">{stepTitle(wizStep)}</p>
      </div>

      {wizStep === 1 && (
        <div className="src-wiz-body src-wiz-body--tight">
          <div className="src-type-field">
            <label className="field-lbl" htmlFor="new-source-type">
              Source format
            </label>
            <select
              id="new-source-type"
              className="src-type-select"
              value={connType}
              onChange={(e) => {
                setConnType(e.target.value);
                setProbeResult(null);
                setConnOutputMapping({});
              }}
            >
              {SOURCE_TYPE_OPTIONS.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title}
                </option>
              ))}
            </select>
            <p className="src-type-hint">{SOURCE_TYPE_OPTIONS.find((c) => c.id === connType)?.hint}</p>
          </div>
          {connectorTemplates.length > 0 ? (
            <div className="src-template-block" style={{ marginTop: 16 }}>
              <span className="field-lbl">Templates (Alpha Vantage)</span>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 8 }}>
                {connectorTemplates.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    className="btn-secondary"
                    style={{ fontSize: 12 }}
                    onClick={() => {
                      setConnType(t.connector_type);
                      setConnName(t.name);
                      setConnUrl(t.endpoint);
                      setConnOutputMapping(t.output_mapping || {});
                      setProbeResult(null);
                      setWizStep(2);
                    }}
                  >
                    {t.name}
                  </button>
                ))}
              </div>
              <p className="connector-type-hint" style={{ marginTop: 8 }}>
                Fills REST URL + field mapping. After create, set the Alpha Vantage key on the connector (edit in inventory or
                re-save auth) if the first poll returns an error.
              </p>
            </div>
          ) : null}
        </div>
      )}

      {wizStep === 2 && (
        <div className="src-wiz-body">
          <div className="admin-form-grid">
            <label className="field field--wide">
              <span className="field-lbl">Display name</span>
              <input
                placeholder="e.g. ECB press releases"
                value={connName}
                onChange={(e) => setConnName(e.target.value)}
              />
            </label>
            {connType === "upload" && (
              <div className="field field--wide">
                <span className="field-lbl">Upload</span>
                <p className="connector-type-hint">No URL yet. Poll is a no-op until upload ingestion is implemented.</p>
              </div>
            )}
            {connectorNeedsUrl(connType) && (
              <label className="field field--wide">
                <span className="field-lbl">{connectorUrlLabel(connType)}</span>
                <input
                  placeholder={
                    connType === "rss"
                      ? "https://example.com/feed.xml"
                      : connType === "scraper"
                        ? "https://example.com/news/article"
                        : connType === "market_analysis"
                          ? "NVDA or NVDA,AAPL,MSFT"
                          : "https://api.example.com/v1/items"
                  }
                  value={connUrl}
                  onChange={(e) => {
                    setConnUrl(e.target.value);
                    setProbeResult(null);
                  }}
                  autoComplete="url"
                />
              </label>
            )}
            {connType === "scraper" && (
              <>
                <label className="field field--wide">
                  <span className="field-lbl">Title selector</span>
                  <input
                    placeholder="CSS selector (optional, default h1, h2, h3)"
                    value={scraperTitleSel}
                    onChange={(e) => setScraperTitleSel(e.target.value)}
                  />
                </label>
                <label className="field field--wide">
                  <span className="field-lbl">Body selector</span>
                  <input
                    placeholder="CSS selector (optional, default p)"
                    value={scraperBodySel}
                    onChange={(e) => setScraperBodySel(e.target.value)}
                  />
                </label>
              </>
            )}
          </div>
        </div>
      )}

      {wizStep === 3 && connType === "market_analysis" && (
        <div className="src-wiz-body">
          <p className="connector-type-hint" style={{ margin: 0 }}>
            Analysis runs manually from Research (or on your schedule once scheduled polling exists). Each run takes about
            60 seconds. Store your Alpha Vantage key in <code>.env</code> / Admin env — you can also mirror it in connector auth
            for templates. Press <strong>Create source</strong>, then open Research → Feeds → <strong>Analyse ticker…</strong>.
          </p>
        </div>
      )}
      {wizStep === 3 && connType !== "market_analysis" && (
        <div className="src-wiz-body">
          <div className="src-wiz-probe-hint">
            <span className="src-wiz-probe-ic" aria-hidden="true">
              ⚡
            </span>
            <div>
              <strong>Fetch preview</strong>
              <p className="connector-type-hint" style={{ margin: "4px 0 0" }}>
                We request your endpoint like Research does (nothing is stored until you finish). Optional keywords below mirror
                keyword filtering — leave empty to count every non-empty item.
              </p>
            </div>
          </div>
          <label className="field field--wide" style={{ marginTop: 12 }}>
            <span className="field-lbl">Try keywords (comma-separated)</span>
            <input
              placeholder="e.g. inflation, GDP"
              value={draftKw}
              onChange={(e) => setDraftKw(e.target.value)}
            />
          </label>
          <div className="src-wiz-probe-actions">
            <button type="button" className="btn-secondary" disabled={!canMutate || probeLoading} onClick={() => void runProbe()}>
              {probeLoading ? "Testing…" : "Run test again"}
            </button>
          </div>
          {probeLoading && !probeResult && (
            <div className="src-wiz-status src-wiz-status--pending">
              <span className="pulse-dot" aria-hidden="true" />
              Contacting endpoint…
            </div>
          )}
          {probeResult && (
            <div
              className={`src-wiz-probe-result${probeResult.ok ? " src-wiz-probe-result--ok" : " src-wiz-probe-result--err"}`}
              role="status"
            >
              {probeResult.ok ? (
                <>
                  <div className="src-wiz-probe-head">
                    <span className="src-wiz-probe-head__ic" aria-hidden="true">
                      ✓
                    </span>
                    <div>
                      <h3 className="src-wiz-probe-head__title">Connection successful</h3>
                      <p className="src-wiz-probe-head__sub">Endpoint responded and we parsed content.</p>
                    </div>
                  </div>
                  <div className="src-wiz-stat-pills" aria-label="Fetch statistics">
                    <span className="src-wiz-stat-pill">
                      <span className="src-wiz-stat-pill__n">{probeResult.fetched_total}</span>
                      <span className="src-wiz-stat-pill__l">in feed</span>
                    </span>
                    {parseDraftKeywords().length > 0 ? (
                      <>
                        <span className="src-wiz-stat-pill src-wiz-stat-pill--accent">
                          <span className="src-wiz-stat-pill__n">{probeResult.matched_count}</span>
                          <span className="src-wiz-stat-pill__l">keyword match</span>
                        </span>
                        <span className="src-wiz-stat-pill">
                          <span className="src-wiz-stat-pill__n">{probeResult.no_match_count}</span>
                          <span className="src-wiz-stat-pill__l">no match</span>
                        </span>
                      </>
                    ) : (
                      <span className="src-wiz-stat-pill src-wiz-stat-pill--muted">
                        <span className="src-wiz-stat-pill__l">No trial keywords — all items counted</span>
                      </span>
                    )}
                  </div>
                  {connType === "rss" && probeResult.fetched_total > 0 && (
                    <p className="src-wiz-feed-footnote">
                      RSS feeds usually ship a fixed window of recent stories (often 20–60) from the publisher. We are not capping
                      your feed at 38 — that count is what the feed XML contained.
                    </p>
                  )}
                  {probeResult.fetched_total === 0 && (
                    <p className="src-wiz-feed-footnote src-wiz-feed-footnote--warn">
                      No text items were found. Check the URL and that the source type matches (RSS vs API).
                    </p>
                  )}
                  {probeResult.fetched_total > 0 &&
                    probeResult.matched_count === 0 &&
                    parseDraftKeywords().length > 0 && (
                      <p className="src-wiz-feed-footnote src-wiz-feed-footnote--warn">
                        Nothing matched your trial keywords. Try broader terms, or add keywords later on Research.
                      </p>
                    )}
                  {probeResult.items.length > 0 && (
                    <div className="src-wiz-sample-block">
                      <div className="src-wiz-sample-block__hd">Sample headlines ({probeResult.items.length} shown)</div>
                      <div className="src-wiz-sample-scroll">
                        {probeResult.items.map((it, i) => {
                          const plain = stripHtmlToPlain(it.title || "(untitled)");
                          return (
                          <div key={i} className="src-wiz-sample-row">
                            <span className="src-wiz-sample-row__title" title={plain}>
                              {plain}
                            </span>
                            {it.url ? (
                              <a
                                className="src-wiz-sample-row__link"
                                href={it.url}
                                target="_blank"
                                rel="noopener noreferrer"
                              >
                                Open
                              </a>
                            ) : null}
                          </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <div className="src-wiz-probe-head src-wiz-probe-head--err">
                  <span className="src-wiz-probe-head__ic" aria-hidden="true">
                    ✕
                  </span>
                  <div>
                    <h3 className="src-wiz-probe-head__title">Could not reach this source</h3>
                    <p className="connector-type-hint" style={{ margin: "6px 0 0" }}>
                      {probeResult.error || "Unknown error"}
                    </p>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {wizStep === 4 && doneSummary && (
        <div className="src-wiz-body">
          <div className="src-wiz-status src-wiz-status--ok">
            <span className="src-wiz-status-ic" aria-hidden="true">
              ✓
            </span>
            <div>
              <strong>{doneSummary.name}</strong>
              <p className="connector-type-hint" style={{ margin: "6px 0 0" }}>
                Source is saved and enabled.
                {doneSummary.initial_poll
                  ? " A first poll was run automatically so Research can open on fresh data."
                  : " No background poll ran for this source type — use Research preview or Poll now when applicable."}
              </p>
              {doneSummary.initial_poll?.errors && doneSummary.initial_poll.errors.length > 0 && (
                <p className="field-error" style={{ marginTop: 8 }}>
                  First poll error: {doneSummary.initial_poll.errors[0]}
                </p>
              )}
              {!doneSummary.initial_poll?.errors?.length && doneSummary.initial_poll && (
                <p className="connector-type-hint" style={{ marginTop: 8 }}>
                  Poll summary: {doneSummary.initial_poll.fetched_total ?? 0} fetched, {doneSummary.initial_poll.ingested ?? 0}{" "}
                  matched keywords (or counted when no keywords are set).
                  {(doneSummary.initial_poll.fetched_total ?? 0) === 0 &&
                    (doneSummary.initial_poll.ingested ?? 0) === 0 &&
                    " If you expected items, verify the URL and type, then use Poll now in the list."}
                </p>
              )}
            </div>
          </div>
        </div>
      )}

      {createError && <p className="field-error">{createError}</p>}

      <div className="admin-panel-ft src-wiz-ft">
        {wizStep === 1 && (
          <button type="button" className="btn-primary" onClick={() => setWizStep(2)}>
            Next: connection
          </button>
        )}
        {wizStep === 2 && (
          <>
            <button type="button" className="btn-secondary" onClick={() => setWizStep(1)}>
              Back
            </button>
            <button type="button" className="btn-primary" disabled={!canAdvanceFrom2} onClick={() => setWizStep(3)}>
              Next: live test
            </button>
          </>
        )}
        {wizStep === 3 && (
          <>
            <button type="button" className="btn-secondary" onClick={() => setWizStep(2)}>
              Back
            </button>
            <button
              type="button"
              className="btn-primary"
              disabled={
                !canMutate ||
                createLoading ||
                (connectorNeedsUrl(connType) && !connUrl.trim()) ||
                (showTokenHint && !hasSetupCredential())
              }
              title={
                showTokenHint && !hasSetupCredential()
                  ? "Save the same admin token on System tab as server ADMIN_TOKEN"
                  : undefined
              }
              onClick={() => void submitCreate()}
            >
              {createLoading ? "Saving…" : "Create source"}
            </button>
          </>
        )}
        {wizStep === 4 && (
          <button type="button" className="btn-primary" onClick={resetWizard}>
            Add another source
          </button>
        )}
        {showTokenHint && !hasSetupCredential() && wizStep < 4 && (
          <span className="admin-inline-hint">Paste server token on System tab, then Save.</span>
        )}
      </div>
    </section>
  );
}

export function Admin() {
  const [searchParams, setSearchParams] = useSearchParams();
  const tab = useMemo(() => tabFromSearch(searchParams), [searchParams]);

  function goTab(next: AdminTab) {
    if (next === "models") setSearchParams({}, { replace: true });
    else setSearchParams({ tab: next }, { replace: true });
  }

  const { data: healthInfo } = useSWR<{ admin_auth_required?: boolean; user_auth_enabled?: boolean; access_requests_enabled?: boolean }>(
    "/api/health",
    apiGet,
    { refreshInterval: 60_000 },
  );
  type MeUser = {
    email?: string;
    is_admin?: boolean;
    subscription_tier?: string;
    setup_access?: { models: boolean; system: boolean; user_admin_tab: boolean };
  };
  const { data: meData } = useSWR<{ authenticated?: boolean; user?: MeUser | null }>(
    healthInfo?.user_auth_enabled ? "/api/auth/me" : null,
    apiGet,
    { refreshInterval: 60_000 },
  );
  const sa = meData?.user?.setup_access;
  const operatorOnlySession = hasSetupCredential() && !hasUserAccessToken();
  const showModelsTab = !healthInfo?.user_auth_enabled || operatorOnlySession || sa?.models === true;
  const showSystemTab = !healthInfo?.user_auth_enabled || operatorOnlySession || sa?.system === true;
  const showBlogTab = showSystemTab;
  const showUsersTab = Boolean(
    healthInfo?.user_auth_enabled && (operatorOnlySession || meData?.user?.setup_access?.user_admin_tab || meData?.user?.is_admin),
  );
  const showAuditTab = Boolean(!healthInfo?.user_auth_enabled || operatorOnlySession || meData?.user?.is_admin);
  const premiumOllamaLock = Boolean(
    healthInfo?.user_auth_enabled && showModelsTab && Boolean(meData?.user) && !meData?.user?.is_admin && !operatorOnlySession,
  );
  const canAdminProviders = Boolean(!healthInfo?.user_auth_enabled || operatorOnlySession || meData?.user?.is_admin);

  const providersKey =
    healthInfo?.user_auth_enabled && meData !== undefined && !showModelsTab ? null : "/api/admin/providers";
  const { data, mutate } = useSWR<Provider[]>(providersKey, apiGet);
  const overviewKey = healthInfo?.user_auth_enabled && meData === undefined ? null : "/api/admin/overview";
  const { data: overview, mutate: overviewMutate } = useSWR<Overview>(overviewKey, apiGet);
  const auditMeReady = !healthInfo?.user_auth_enabled || meData !== undefined;
  const auditKey = showAuditTab && auditMeReady ? "/api/admin/audit?limit=100" : null;
  const { data: audit } = useSWR<AuditEvent[]>(auditKey, apiGet);
  const { mutate: globalMutate } = useSWRConfig();
  const { data: connectors, mutate: connectorsMutate } = useSWR<Connector[]>("/api/connectors", apiGet);
  const [name, setName] = useState("");
  const [providerType, setProviderType] = useState("local_ollama");
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [health, setHealth] = useState<Record<string, unknown> | null>(null);
  const [modelsByProvider, setModelsByProvider] = useState<Record<string, string[]>>({});
  const [modelErrors, setModelErrors] = useState<Record<string, string>>({});
  const [loadingModels, setLoadingModels] = useState<string | null>(null);
  const [providerDiagnostics, setProviderDiagnostics] = useState<Record<string, string>>({});
  const [providerHealthById, setProviderHealthById] = useState<Record<string, "ok" | "error" | "unknown">>({});
  const [testingProviderId, setTestingProviderId] = useState<string | null>(null);
  const [savingApiKeyProviderId, setSavingApiKeyProviderId] = useState<string | null>(null);
  const [savingBaseUrlProviderId, setSavingBaseUrlProviderId] = useState<string | null>(null);
  const [providerApiKeyDraftById, setProviderApiKeyDraftById] = useState<Record<string, string>>({});
  const [providerBaseUrlDraftById, setProviderBaseUrlDraftById] = useState<Record<string, string>>({});
  const [providerConnectModal, setProviderConnectModal] = useState<{
    open: boolean;
    stage: "connecting" | "testing" | "success" | "error";
    title: string;
    detail: string;
  }>({
    open: false,
    stage: "connecting",
    title: "",
    detail: "",
  });
  const [connectorDiagnostics, setConnectorDiagnostics] = useState<Record<string, string>>({});
  const [selectedConnector, setSelectedConnector] = useState<string>("");
  const [connectorRuns, setConnectorRuns] = useState<ConnectorRun[]>([]);
  const [adminTokenInput, setAdminTokenInput] = useState(localStorage.getItem("sentient_admin_token") || "");
  const [modelDraftByProvider, setModelDraftByProvider] = useState<Record<string, string>>({});
  const [deleteModal, setDeleteModal] = useState<{ open: boolean; providerId: string; providerName: string }>({
    open: false,
    providerId: "",
    providerName: "",
  });
  const [deleteConnectorModal, setDeleteConnectorModal] = useState<{ open: boolean; id: string; name: string }>({
    open: false,
    id: "",
    name: "",
  });
  const [resetPollsModal, setResetPollsModal] = useState<{ open: boolean; reason: string }>({
    open: false,
    reason: "",
  });
  const [clearSignalsModal, setClearSignalsModal] = useState<{ open: boolean; reason: string }>({
    open: false,
    reason: "",
  });
  const [pollFlash, setPollFlash] = useState<string | null>(null);
  const [providerDiagnosticsHistory, setProviderDiagnosticsHistory] = useState<Record<string, ProviderDiagnosticRun[]>>({});
  const [tokenBump, setTokenBump] = useState(0);
  const [invSearch, setInvSearch] = useState("");
  const [invTypeFilter, setInvTypeFilter] = useState("all");
  const [invSort, setInvSort] = useState<InventorySort>("newest");
  const nativeModelsPrefetched = useRef(new Set<string>());
  const canMutate = useMemo(() => {
    if (!healthInfo?.user_auth_enabled) return canPerformAdminMutation(healthInfo?.admin_auth_required);
    return Boolean(showModelsTab && (hasSetupCredential() || sa?.models));
  }, [healthInfo?.admin_auth_required, healthInfo?.user_auth_enabled, showModelsTab, sa?.models, tokenBump]);
  const canMutateSystem = useMemo(() => {
    if (!healthInfo?.user_auth_enabled) return canPerformAdminMutation(healthInfo?.admin_auth_required);
    return Boolean(showSystemTab && (hasSetupCredential() || meData?.user?.is_admin));
  }, [healthInfo?.admin_auth_required, healthInfo?.user_auth_enabled, showSystemTab, meData?.user?.is_admin, tokenBump]);
  const canMutateConnectors = useMemo(
    () => canPerformConnectorMutation(healthInfo),
    [healthInfo?.admin_auth_required, healthInfo?.user_auth_enabled, tokenBump],
  );

  useEffect(() => {
    if (!healthInfo?.user_auth_enabled) return;
    if (tab === "models" && !showModelsTab) setSearchParams({ tab: "connectors" }, { replace: true });
    else if (tab === "system" && !showSystemTab) setSearchParams({ tab: "connectors" }, { replace: true });
    else if (tab === "blog" && !showBlogTab) setSearchParams({ tab: "connectors" }, { replace: true });
    else if (tab === "audit" && !showAuditTab) setSearchParams({ tab: "connectors" }, { replace: true });
    else if (tab === "users" && !showUsersTab) setSearchParams({ tab: "connectors" }, { replace: true });
  }, [healthInfo?.user_auth_enabled, showModelsTab, showSystemTab, showBlogTab, showAuditTab, showUsersTab, tab, setSearchParams]);

  const filteredConnectors = useMemo(() => {
    let rows = [...(connectors || [])];
    if (invTypeFilter !== "all") {
      rows = rows.filter((c) => c.connector_type === invTypeFilter);
    }
    const q = invSearch.trim().toLowerCase();
    if (q) {
      rows = rows.filter(
        (c) =>
          c.name.toLowerCase().includes(q) ||
          (c.endpoint && c.endpoint.toLowerCase().includes(q)) ||
          c.id.toLowerCase().includes(q),
      );
    }
    if (invSort === "newest") {
      rows.sort((a, b) => {
        const ta = a.created_at ? new Date(a.created_at).getTime() : 0;
        const tb = b.created_at ? new Date(b.created_at).getTime() : 0;
        return tb - ta;
      });
    } else if (invSort === "name_asc") {
      rows.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
    } else if (invSort === "name_desc") {
      rows.sort((a, b) => b.name.localeCompare(a.name, undefined, { sensitivity: "base" }));
    } else if (invSort === "type") {
      rows.sort((a, b) =>
        a.connector_type === b.connector_type ? a.name.localeCompare(b.name) : a.connector_type.localeCompare(b.connector_type),
      );
    }
    return rows;
  }, [connectors, invSearch, invTypeFilter, invSort]);

  useEffect(() => {
    if (providerType === "local_ollama" || providerType === "ollama") {
      const baked = (import.meta.env.VITE_OLLAMA_BASE_URL || "").trim();
      setBaseUrl((prev) => prev || baked || "http://127.0.0.1:11434");
      return;
    }
    if (providerType === "openai_compatible") {
      setBaseUrl((prev) => prev || "https://api.example.com/v1");
    }
  }, [providerType]);

  async function add() {
    setProviderConnectModal({
      open: true,
      stage: "connecting",
      title: "Connecting provider",
      detail: "Saving credentials and establishing the provider connection…",
    });
    try {
      const created = await apiPost<Provider>("/api/admin/providers", {
        name,
        provider_type: providerType,
        api_key: (providerType === "local_ollama" || providerType === "ollama") ? null : apiKey || null,
        base_url:
          providerType === "local_ollama" || providerType === "ollama" || providerType === "openai_compatible"
            ? baseUrl || null
            : null,
      });
      setProviderConnectModal({
        open: true,
        stage: "testing",
        title: "Testing connection",
        detail: "Running a live model-provider health check…",
      });
      const test = await apiPost<{ ok: boolean; latency_ms: number; models_count: number; error?: string }>(
        `/api/admin/providers/${created.id}/test`,
      );
      if (test.ok) {
        setProviderConnectModal({
          open: true,
          stage: "success",
          title: "Connection established",
          detail: `Provider reachable (${test.models_count} models, ${test.latency_ms}ms).`,
        });
        setProviderHealthById((prev) => ({ ...prev, [created.id]: "ok" }));
        setProviderDiagnostics((prev) => ({ ...prev, [created.id]: `OK • ${test.latency_ms}ms • ${test.models_count} models` }));
      } else {
        setProviderConnectModal({
          open: true,
          stage: "error",
          title: "Saved but test failed",
          detail: test.error || "Could not verify provider connection right now.",
        });
        setProviderHealthById((prev) => ({ ...prev, [created.id]: "error" }));
      }
      setName("");
      setApiKey("");
      setBaseUrl("");
      await mutate();
      void loadProviderDiagnostics(created.id);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Could not save provider";
      setProviderConnectModal({
        open: true,
        stage: "error",
        title: "Connection failed",
        detail: msg,
      });
    }
  }

  async function fetchModels(providerId: string) {
    setLoadingModels(providerId);
    try {
      const result = await apiGet<{ models: string[]; error?: string }>(`/api/admin/providers/${providerId}/models`);
      setModelsByProvider((prev) => ({ ...prev, [providerId]: result.models || [] }));
      setModelDraftByProvider((prev) => ({ ...prev, [providerId]: result.models?.[0] || prev[providerId] || "" }));
      if (result.error) {
        setModelErrors((e) => ({ ...e, [providerId]: result.error || "" }));
        setProviderHealthById((prev) => ({ ...prev, [providerId]: "error" }));
      } else {
        setModelErrors((e) => {
          const n = { ...e };
          delete n[providerId];
          return n;
        });
        setProviderHealthById((prev) => ({ ...prev, [providerId]: "ok" }));
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Could not fetch models";
      setModelErrors((prev) => ({ ...prev, [providerId]: msg }));
      setProviderHealthById((prev) => ({ ...prev, [providerId]: "error" }));
    } finally {
      setLoadingModels(null);
    }
  }

  async function setProviderModel(providerId: string, model: string) {
    const p = data?.find((x) => x.id === providerId);
    if (!p) return;
    await apiPatch(`/api/admin/providers/${providerId}`, {
      name: p.name,
      provider_type: p.provider_type,
      base_url: p.base_url ?? null,
      active_model: model,
    });
    mutate();
  }

  function providerLabel(p: Provider): string {
    const byType: Record<string, string> = {
      local_ollama: "Ollama-Native",
      cloud_ollama: "Cloud Ollama",
      ollama: "Ollama",
      openai: "OpenAI",
      openai_compatible: "OpenAI Compatible",
      anthropic: "Anthropic",
      gemini: "Gemini",
    };
    return p.name?.trim() || byType[p.provider_type] || "Provider";
  }

  function providerTypeLabel(providerType: string): string {
    if (providerType === "local_ollama") return "Ollama-Native";
    const map: Record<string, string> = {
      cloud_ollama: "Cloud Ollama",
      ollama: "Ollama",
      openai: "OpenAI",
      openai_compatible: "OpenAI compatible",
      anthropic: "Anthropic",
      gemini: "Gemini",
    };
    return map[providerType] || providerType;
  }

  function providerHealthStatus(providerId: string): "ok" | "error" | "unknown" {
    const cached = providerHealthById[providerId];
    if (cached) return cached;
    const diag = providerDiagnostics[providerId] || "";
    const modelErr = modelErrors[providerId] || "";
    const text = `${diag} ${modelErr}`.toLowerCase();
    if (!text.trim()) return "unknown";
    if (text.includes("error") || text.includes("failed") || text.includes("could not reach")) return "error";
    if (text.includes("ok")) return "ok";
    return "unknown";
  }

  async function testProvider(providerId: string) {
    setTestingProviderId(providerId);
    setProviderConnectModal({
      open: true,
      stage: "testing",
      title: "Testing connection",
      detail: "Running a live provider health check…",
    });
    try {
      const result = await apiPost<{ ok: boolean; latency_ms: number; models_count: number; error?: string }>(
        `/api/admin/providers/${providerId}/test`,
      );
      const label = result.ok
        ? `OK • ${result.latency_ms}ms • ${result.models_count} models`
        : `Error • ${result.latency_ms}ms • ${result.error || "test failed"}`;
      setProviderDiagnostics((prev) => ({ ...prev, [providerId]: label }));
      setProviderHealthById((prev) => ({ ...prev, [providerId]: result.ok ? "ok" : "error" }));
      setProviderConnectModal({
        open: true,
        stage: result.ok ? "success" : "error",
        title: result.ok ? "Connection healthy" : "Connection failed",
        detail: result.ok
          ? `Provider reachable (${result.models_count} models, ${result.latency_ms}ms).`
          : result.error || "Could not reach this provider right now.",
      });
      void loadProviderDiagnostics(providerId);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Test connection failed";
      setProviderDiagnostics((prev) => ({ ...prev, [providerId]: `Error • ${msg}` }));
      setProviderHealthById((prev) => ({ ...prev, [providerId]: "error" }));
      setProviderConnectModal({
        open: true,
        stage: "error",
        title: "Connection failed",
        detail: msg,
      });
    } finally {
      setTestingProviderId(null);
    }
  }

  async function saveProviderApiKey(providerId: string) {
    const provider = data?.find((x) => x.id === providerId);
    if (!provider) return;
    const draft = (providerApiKeyDraftById[providerId] || "").trim();
    if (!draft) return;
    setSavingApiKeyProviderId(providerId);
    try {
      await apiPatch(`/api/admin/providers/${providerId}`, {
        name: provider.name,
        provider_type: provider.provider_type,
        base_url: provider.base_url ?? null,
        active_model: provider.active_model ?? null,
        api_key: draft,
      });
      setProviderApiKeyDraftById((prev) => ({ ...prev, [providerId]: "" }));
      await mutate();
      await testProvider(providerId);
    } finally {
      setSavingApiKeyProviderId(null);
    }
  }

  async function saveLocalOllamaBaseUrl(providerId: string) {
    const provider = data?.find((x) => x.id === providerId);
    if (!provider) return;
    const nextBase = (providerBaseUrlDraftById[providerId] || provider.base_url || "").trim();
    if (!nextBase) return;
    setSavingBaseUrlProviderId(providerId);
    try {
      await apiPatch(`/api/admin/providers/${providerId}`, {
        name: provider.name,
        provider_type: provider.provider_type,
        base_url: nextBase,
        active_model: provider.active_model ?? null,
      });
      await mutate();
      await testProvider(providerId);
    } finally {
      setSavingBaseUrlProviderId(null);
    }
  }

  async function loadProviderDiagnostics(providerId: string) {
    if (!showModelsTab) return;
    const result = await apiGet<{ rows: ProviderDiagnosticRun[]; error?: string }>(
      `/api/admin/providers/${providerId}/diagnostics?limit=20`,
    );
    if (result.error) return;
    setProviderDiagnosticsHistory((prev) => ({ ...prev, [providerId]: result.rows || [] }));
  }

  async function testConnector(connectorId: string) {
    const result = await apiPost<{ ok: boolean; message: string }>(`/api/connectors/${connectorId}/test`);
    setConnectorDiagnostics((prev) => ({ ...prev, [connectorId]: result.message || (result.ok ? "OK" : "Failed") }));
    if (selectedConnector === connectorId) {
      void loadConnectorRuns(connectorId);
    }
  }

  async function loadConnectorRuns(connectorId: string) {
    setSelectedConnector(connectorId);
    const rows = await apiGet<ConnectorRun[]>(`/api/connectors/${connectorId}/runs?limit=20`);
    setConnectorRuns(rows);
  }

  function saveAdminToken() {
    localStorage.setItem("sentient_admin_token", adminTokenInput.trim());
    setTokenBump((n) => n + 1);
  }

  function clearOwnerSetupSession() {
    localStorage.removeItem("sentient_operator_token");
    localStorage.removeItem("sentient_admin_token");
    setAdminTokenInput("");
    setTokenBump((n) => n + 1);
    window.location.assign("/setup");
  }

  async function deleteProvider(providerId: string) {
    await apiDelete(`/api/admin/providers/${providerId}`);
    mutate();
  }

  async function deleteConnectorRow(connectorId: string) {
    await apiDelete(`/api/connectors/${connectorId}`);
    if (selectedConnector === connectorId) {
      setSelectedConnector("");
      setConnectorRuns([]);
    }
    void connectorsMutate();
    void overviewMutate();
  }

  async function resetPolls(reason: string) {
    await apiPost("/api/admin/system/reset-polls", { reason });
    overviewMutate();
  }

  async function clearAllSignals(reason: string) {
    await apiPost("/api/admin/system/clear-signals", { reason });
    overviewMutate();
    void globalMutate("/api/signals");
  }

  async function pollConnectorFromAdmin(id: string) {
    const { status, data } = await apiPostWithStatus<Record<string, unknown>>(`/api/connectors/${id}/poll`);
    if (status === 202) {
      const jid = typeof data.job_id === "string" ? data.job_id : "";
      setPollFlash(jid ? `Queued job ${jid}` : "Poll queued");
      window.setTimeout(() => setPollFlash(null), 8000);
    }
    await Promise.all([connectorsMutate(), overviewMutate()]);
  }

  useEffect(() => {
    if (!data || data.length === 0) return;
    if (!showModelsTab) return;
    void Promise.all(data.map((p) => loadProviderDiagnostics(p.id)));
  }, [data, showModelsTab]);

  useEffect(() => {
    if (!premiumOllamaLock || !data?.length) return;
    for (const p of data) {
      if (p.provider_type !== "local_ollama") continue;
      if (nativeModelsPrefetched.current.has(p.id)) continue;
      nativeModelsPrefetched.current.add(p.id);
      void fetchModels(p.id);
    }
  }, [premiumOllamaLock, data]);

  return (
    <div className="admin-shell">
      <aside className="admin-rail" aria-label="Setup sections">
        <div className="admin-rail-brand">
          <span className="admin-rail-dot" />
          Setup
        </div>
        {showModelsTab ? (
          <button type="button" className={`admin-rail-item${tab === "models" ? " active" : ""}`} onClick={() => goTab("models")}>
            Models
          </button>
        ) : null}
        <button type="button" className={`admin-rail-item${tab === "connectors" ? " active" : ""}`} onClick={() => goTab("connectors")}>
          Sources
        </button>
        {showSystemTab ? (
          <button type="button" className={`admin-rail-item${tab === "system" ? " active" : ""}`} onClick={() => goTab("system")}>
            System
          </button>
        ) : null}
        {showBlogTab ? (
          <button type="button" className={`admin-rail-item${tab === "blog" ? " active" : ""}`} onClick={() => goTab("blog")}>
            Blog
          </button>
        ) : null}
        {showAuditTab ? (
          <button type="button" className={`admin-rail-item${tab === "audit" ? " active" : ""}`} onClick={() => goTab("audit")}>
            Audit
          </button>
        ) : null}
        {showUsersTab ? (
          <button type="button" className={`admin-rail-item${tab === "users" ? " active" : ""}`} onClick={() => goTab("users")}>
            Users
          </button>
        ) : null}
      </aside>

      <div className="admin-workspace admin-workspace--wide">
        <header className="admin-workspace-head">
          {healthInfo?.user_auth_enabled && hasUserAccessToken() && !showModelsTab ? (
            <p className="auth-callout auth-callout--warn" style={{ marginBottom: 14 }}>
              Your account can manage <strong>Sources</strong> here (shared feeds and your own). Upgrade to premium or ask an administrator for models, system tools, and user provisioning.
            </p>
          ) : null}
          <h1 className="admin-workspace-title">
            {tab === "models" && "Model providers"}
            {tab === "connectors" && "Sources"}
            {tab === "system" && "System status"}
            {tab === "blog" && "Blog"}
            {tab === "audit" && "Audit trail"}
            {tab === "users" && "Users"}
          </h1>
          <p className="admin-workspace-sub">
            {tab === "models" && "Optional LLM providers for chat experiments — sourcing uses connectors only."}
            {tab === "connectors" && "Add feeds and APIs, set keywords, poll, and inspect runs."}
            {tab === "system" && "API status, optional browser token, and maintenance."}
            {tab === "blog" && "Publish articles for the public site — roadmap, releases, and narrative."}
            {tab === "audit" && "Automatic log of admin actions (polls, deletes, maintenance) for compliance and debugging."}
            {tab === "users" && "Create accounts and set initial passwords — share credentials through a secure channel."}
          </p>
        </header>

        {pollFlash && (
          <div className="field-error" style={{ margin: "0 0 12px" }}>
            {pollFlash}
          </div>
        )}

        {tab === "connectors" && (
          <div className="admin-panels">
            <NewSourceWizard
              canMutate={canMutateConnectors}
              showTokenHint={Boolean(
                healthInfo?.admin_auth_required && !hasSetupCredential() && !(healthInfo?.user_auth_enabled && hasUserAccessToken()),
              )}
              onSuccess={() => {
                void globalMutate("/api/connectors");
                void connectorsMutate();
                void overviewMutate();
              }}
            />

            <section className="admin-panel admin-panel--list">
              <div className="admin-panel-hd">
                <span className="panel-kicker">Inventory</span>
                <h2>Sources</h2>
                <div className="inv-filter-shell" role="search" aria-label="Filter and sort sources">
                  <div className="inv-filter-inner">
                    <label className="inv-filter-search-wrap">
                      <span className="inv-filter-search-ic" aria-hidden="true">
                        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
                          <circle cx="6.75" cy="6.75" r="4.25" stroke="currentColor" strokeWidth="1.25" opacity="0.4" />
                          <path d="M10 10 14 14" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" opacity="0.4" />
                        </svg>
                      </span>
                      <input
                        type="search"
                        className="inv-filter-search"
                        placeholder="Search name, URL, id…"
                        value={invSearch}
                        onChange={(e) => setInvSearch(e.target.value)}
                        autoComplete="off"
                      />
                    </label>
                    <span className="inv-filter-divider" aria-hidden="true" />
                    <div className="inv-filter-ctrl">
                      <span className="inv-filter-ctrl-lbl" id="inv-type-lbl">
                        Type
                      </span>
                      <select
                        className="inv-filter-select"
                        aria-labelledby="inv-type-lbl"
                        value={invTypeFilter}
                        onChange={(e) => setInvTypeFilter(e.target.value)}
                      >
                        {INVENTORY_TYPE_FILTERS.map((f) => (
                          <option key={f.id} value={f.id}>
                            {f.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <span className="inv-filter-divider" aria-hidden="true" />
                    <div className="inv-filter-ctrl">
                      <span className="inv-filter-ctrl-lbl" id="inv-sort-lbl">
                        Sort
                      </span>
                      <select
                        className="inv-filter-select"
                        aria-labelledby="inv-sort-lbl"
                        value={invSort}
                        onChange={(e) => setInvSort(e.target.value as InventorySort)}
                      >
                        <option value="newest">Newest first</option>
                        <option value="name_asc">Name A–Z</option>
                        <option value="name_desc">Name Z–A</option>
                        <option value="type">By type</option>
                      </select>
                    </div>
                  </div>
                </div>
              </div>
              <div className="provider-list">
                {filteredConnectors.map((c) => (
                  <article key={c.id} className="provider-row">
                    <div className="provider-row-main">
                      <div>
                        <div className="provider-titleline">
                          <span className={`status-dot ${c.enabled ? "on" : "off"}`} aria-hidden="true" />
                          <div className="provider-name provider-name--sm">{c.name}</div>
                        </div>
                        <div className="provider-meta">
                          <span className="meta-chip">{c.connector_type}</span>
                          <span className="mono-pill">id:{c.id.slice(0, 8)}</span>
                        </div>
                        {c.connector_type !== "upload" && (
                          <div className="provider-model-val provider-model-val--subtle">{c.endpoint}</div>
                        )}
                      </div>
                      <div className="provider-row-actions">
                        <button
                          type="button"
                          className="btn-secondary"
                          disabled={!(c.owner_user_id ? canMutateConnectors : canMutate)}
                          onClick={() => void pollConnectorFromAdmin(c.id)}
                        >
                          Poll now
                        </button>
                        <button type="button" className="btn-secondary" onClick={() => void testConnector(c.id)}>
                          Test connection
                        </button>
                        <button type="button" className="btn-secondary" onClick={() => void loadConnectorRuns(c.id)}>
                          View runs
                        </button>
                        <button
                          type="button"
                          className="btn-secondary"
                          disabled={!(c.owner_user_id ? canMutateConnectors : canMutate)}
                          onClick={() => setDeleteConnectorModal({ open: true, id: c.id, name: c.name })}
                        >
                          Delete
                        </button>
                      </div>
                    </div>
                    {connectorDiagnostics[c.id] && <div className="provider-meta">{connectorDiagnostics[c.id]}</div>}
                  </article>
                ))}
                {(!connectors || connectors.length === 0) && <p className="rp-muted">No sources yet.</p>}
                {connectors && connectors.length > 0 && filteredConnectors.length === 0 && (
                  <p className="rp-muted">No sources match your search or filters.</p>
                )}
              </div>
              <div className="admin-block">
                <span className="field-lbl">Run history{selectedConnector ? " (selected source)" : ""}</span>
                <div className="provider-list admin-sublist">
                  {connectorRuns.map((r) => (
                    <article key={r.id} className="provider-row">
                      <div className="provider-row-main">
                        <div>
                          <div className="provider-name provider-name--sm">
                            {r.run_type} • {r.status}
                          </div>
                          <div className="provider-meta">
                            <span>ingested: {r.ingested}</span>
                            <span>skipped (no keyword match): {r.skipped_no_match ?? 0}</span>
                            <span>skipped (duplicate): {r.skipped_duplicate ?? 0}</span>
                            <span>errors: {r.error_count}</span>
                          </div>
                          <div className="provider-meta">{r.message}</div>
                        </div>
                        <span className="mono-pill">{new Date(r.finished_at).toLocaleString()}</span>
                      </div>
                    </article>
                  ))}
                  {connectorRuns.length === 0 && (
                    <p className="rp-muted">Choose “View runs” on a source to load recent poll/test history.</p>
                  )}
                </div>
              </div>
            </section>
          </div>
        )}

        {tab === "models" && (
          <div className="admin-panels">
            {canAdminProviders ? (
            <section className="admin-panel">
              <div className="admin-panel-hd">
                <span className="panel-kicker">Add provider</span>
                <h2>New connection</h2>
              </div>
              <div className="admin-form-grid">
                <label className="field">
                  <span className="field-lbl">Display name</span>
                  <input placeholder="e.g. Production OpenAI" value={name} onChange={(e) => setName(e.target.value)} />
                </label>
                <label className="field">
                  <span className="field-lbl">Provider type</span>
                  <select value={providerType} onChange={(e) => setProviderType(e.target.value)}>
                    <option value="openai">OpenAI</option>
                    <option value="openai_compatible">OpenAI compatible</option>
                    <option value="anthropic">Anthropic</option>
                    <option value="gemini">Gemini</option>
                    <option value="local_ollama">Ollama-Native</option>
                    <option value="cloud_ollama">Ollama (Cloud)</option>
                  </select>
                </label>
                {(providerType === "local_ollama" || providerType === "cloud_ollama") && (
                  <div className="field field--wide">
                    <span className="field-lbl">Ollama mode</span>
                    <div className="provider-meta" style={{ marginTop: 0 }}>
                      {providerType === "local_ollama" ? (
                        <span>Ollama-Native uses no API key and defaults to host.docker.internal:11434.</span>
                      ) : (
                        <span>Cloud Ollama requires an API key and always uses https://ollama.com.</span>
                      )}
                    </div>
                  </div>
                )}
                {(providerType === "local_ollama" || providerType === "ollama" || providerType === "openai_compatible") && (
                  <label className="field field--wide">
                    <span className="field-lbl">Base URL</span>
                    <input
                      placeholder={
                        providerType === "local_ollama" || providerType === "ollama"
                          ? "http://host.docker.internal:11434 or http://localhost:11434"
                          : "https://api.example.com/v1"
                      }
                      value={baseUrl}
                      onChange={(e) => setBaseUrl(e.target.value)}
                    />
                  </label>
                )}
                {(providerType !== "local_ollama" && providerType !== "ollama") && (
                  <label className="field field--wide">
                    <span className="field-lbl">API key</span>
                    <input
                      type="password"
                      placeholder={providerType === "cloud_ollama" ? "Required for Ollama Cloud" : "Stored encrypted"}
                      value={apiKey}
                      onChange={(e) => setApiKey(e.target.value)}
                    />
                  </label>
                )}
              </div>
              <div className="admin-panel-ft admin-panel-ft--split">
                <button type="button" className="btn-primary" onClick={() => void add()}>
                  Save and test connection
                </button>
              </div>
            </section>
            ) : (
              <section className="admin-panel">
                <div className="admin-panel-hd">
                  <span className="panel-kicker">Premium access</span>
                  <h2>Provider credentials</h2>
                </div>
                <p className="connector-type-hint">
                  Premium users can test providers and update API keys for non-native providers. Creating/deleting providers and editing
                  Ollama-Native base URL is limited to administrators.
                </p>
              </section>
            )}

            <section className="admin-panel admin-panel--list">
              <div className="admin-panel-hd">
                <span className="panel-kicker">Configured</span>
                <h2>Providers</h2>
              </div>
              <div className="provider-list">
                {(data || []).map((p) => {
                  const healthState = providerHealthStatus(p.id);
                  const isNativeProvider = p.provider_type === "local_ollama" || p.provider_type === "ollama";
                  const lockNative = premiumOllamaLock && p.provider_type === "local_ollama";
                  const premiumCanEditApiKey = premiumOllamaLock && !isNativeProvider;
                  return (
                  <article key={p.id} className="provider-row">
                    <div className="provider-head">
                      <div>
                        <div className="provider-titleline">
                          <span
                            className={`status-dot ${p.is_active ? "on" : "off"}${
                              p.is_active ? " status-dot--pulse" : ""
                            }`}
                            aria-hidden="true"
                          />
                          <div className="provider-name">{providerLabel(p)}</div>
                        </div>
                        <div className="provider-meta">
                          <span className="meta-chip">{providerTypeLabel(p.provider_type)}</span>
                          <span className="mono-pill">id:{p.id.slice(0, 8)}</span>
                          <span className={p.is_active ? "pill pill--live" : "pill"}>{p.is_active ? "Active" : "Inactive"}</span>
                        </div>
                      </div>
                    </div>
                    {lockNative ? (
                      <div className="provider-grid">
                        <div className="metric-card">
                          <span className="field-lbl">Model</span>
                          <span className="provider-model-val">{p.active_model || "Not set"}</span>
                        </div>
                      </div>
                    ) : (
                      <div className="provider-grid">
                        <div className="metric-card">
                          <span className="field-lbl">Model</span>
                          <span className="provider-model-val">{p.active_model || "Not set"}</span>
                        </div>
                        <div className="metric-card">
                          <span className="field-lbl">Health</span>
                          <span className="provider-model-val provider-model-val--subtle health-inline">
                            <span className={`status-dot status-dot--health ${healthState}`} aria-hidden="true" />
                            {providerDiagnostics[p.id] || modelErrors[p.id] || "No recent checks"}
                          </span>
                        </div>
                        <div className="metric-card">
                          <span className="field-lbl">Last sync</span>
                          <span className="provider-model-val provider-model-val--subtle">
                            {p.last_model_sync_at ? new Date(p.last_model_sync_at).toLocaleString() : "Never"}
                          </span>
                        </div>
                      </div>
                    )}
                    {!lockNative ? (
                    <div className="provider-actions">
                      {canAdminProviders ? (
                        <button type="button" className="btn-secondary" onClick={() => void apiPost(`/api/admin/providers/${p.id}/activate`).then(() => mutate())}>
                          Set active
                        </button>
                      ) : null}
                      <button type="button" className="btn-secondary" onClick={() => void fetchModels(p.id)}>
                        {loadingModels === p.id ? "Fetching…" : "Fetch models"}
                      </button>
                      <button type="button" className="btn-secondary" onClick={() => void testProvider(p.id)}>
                        {testingProviderId === p.id ? "Testing…" : "Test connection"}
                      </button>
                      {canAdminProviders ? (
                        <button
                          type="button"
                          className="btn-secondary"
                          onClick={() => setDeleteModal({ open: true, providerId: p.id, providerName: providerLabel(p) })}
                        >
                          Delete
                        </button>
                      ) : null}
                    </div>
                    ) : null}
                    {lockNative ? (
                      <div className="provider-model-picker">
                        {loadingModels === p.id ? <p className="connector-type-hint">Loading models from Ollama-Native…</p> : null}
                        {modelsByProvider[p.id] && modelsByProvider[p.id].length > 0 ? (
                          <>
                            <label className="field field--wide">
                              <span className="field-lbl">Model selection</span>
                              <select
                                value={modelDraftByProvider[p.id] || ""}
                                onChange={(e) => setModelDraftByProvider((prev) => ({ ...prev, [p.id]: e.target.value }))}
                              >
                                {modelsByProvider[p.id].map((m) => (
                                  <option key={m} value={m}>
                                    {m}
                                  </option>
                                ))}
                              </select>
                            </label>
                            <button
                              type="button"
                              className="btn-primary"
                              onClick={() => {
                                const next = modelDraftByProvider[p.id];
                                if (!next) return;
                                void setProviderModel(p.id, next);
                              }}
                            >
                              Apply model
                            </button>
                          </>
                        ) : loadingModels !== p.id ? (
                          <p className="connector-type-hint">No models returned yet. Ask an administrator to verify the native endpoint.</p>
                        ) : null}
                      </div>
                    ) : (
                    modelsByProvider[p.id] && modelsByProvider[p.id].length > 0 && (
                      <div className="provider-model-picker">
                        <label className="field field--wide">
                          <span className="field-lbl">Model selection</span>
                          <select
                            value={modelDraftByProvider[p.id] || ""}
                            onChange={(e) => setModelDraftByProvider((prev) => ({ ...prev, [p.id]: e.target.value }))}
                          >
                            {modelsByProvider[p.id].map((m) => (
                              <option key={m} value={m}>
                                {m}
                              </option>
                            ))}
                          </select>
                        </label>
                        <button
                          type="button"
                          className="btn-primary"
                          onClick={() => {
                            const next = modelDraftByProvider[p.id];
                            if (!next) return;
                            void setProviderModel(p.id, next);
                          }}
                        >
                          Apply model
                        </button>
                      </div>
                    )
                    )}
                    {canAdminProviders && isNativeProvider ? (
                      <div className="provider-model-picker">
                        <label className="field field--wide">
                          <span className="field-lbl">Ollama-Native base URL</span>
                          <input
                            value={providerBaseUrlDraftById[p.id] ?? (p.base_url || "")}
                            onChange={(e) => setProviderBaseUrlDraftById((prev) => ({ ...prev, [p.id]: e.target.value }))}
                            placeholder="http://host.docker.internal:11434"
                          />
                        </label>
                        <button
                          type="button"
                          className="btn-secondary"
                          disabled={savingBaseUrlProviderId === p.id}
                          onClick={() => void saveLocalOllamaBaseUrl(p.id)}
                        >
                          {savingBaseUrlProviderId === p.id ? "Saving…" : "Save URL"}
                        </button>
                      </div>
                    ) : null}
                    {premiumCanEditApiKey ? (
                      <div className="provider-model-picker">
                        <label className="field field--wide">
                          <span className="field-lbl">API key</span>
                          <input
                            type="password"
                            value={providerApiKeyDraftById[p.id] || ""}
                            onChange={(e) => setProviderApiKeyDraftById((prev) => ({ ...prev, [p.id]: e.target.value }))}
                            placeholder={p.api_key_preview ? `Current: ${p.api_key_preview}` : "Enter API key"}
                          />
                        </label>
                        <button
                          type="button"
                          className="btn-primary"
                          disabled={savingApiKeyProviderId === p.id || !(providerApiKeyDraftById[p.id] || "").trim()}
                          onClick={() => void saveProviderApiKey(p.id)}
                        >
                          {savingApiKeyProviderId === p.id ? "Saving…" : "Save API key"}
                        </button>
                      </div>
                    ) : null}
                    {!lockNative && providerDiagnosticsHistory[p.id] && providerDiagnosticsHistory[p.id].length > 0 && (
                      <div className="provider-diagnostics">
                        <div className="provider-diagnostics-head">
                          <span className="field-lbl">Diagnostics trend</span>
                          <button type="button" className="btn-secondary" onClick={() => void loadProviderDiagnostics(p.id)}>
                            Refresh diagnostics
                          </button>
                        </div>
                        <div className="sparkline" aria-label="Provider health trend">
                          {providerDiagnosticsHistory[p.id].slice(0, 12).reverse().map((row) => (
                            <span key={row.id} className={`sparkline-dot ${row.ok ? "ok" : "error"}`} title={`${new Date(row.created_at).toLocaleString()} • ${row.latency_ms}ms`} />
                          ))}
                        </div>
                        <div className="provider-diagnostics-list">
                          {providerDiagnosticsHistory[p.id].slice(0, 5).map((row) => (
                            <div key={row.id} className="provider-diagnostic-row">
                              <span className={`status-dot status-dot--health ${row.ok ? "ok" : "error"}`} aria-hidden="true" />
                              <span className="provider-model-val provider-model-val--subtle">
                                {new Date(row.created_at).toLocaleString()} • {row.latency_ms}ms • {row.models_count} models
                                {!row.ok && row.error ? ` • ${row.error}` : ""}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </article>
                  );
                })}
                {(data || []).length === 0 && <p className="rp-muted">No providers yet. Optional for chat; not required for sourcing.</p>}
              </div>
            </section>
          </div>
        )}

        {tab === "system" && (
          <section className="admin-panel">
            <div className="admin-panel-hd">
              <span className="panel-kicker">System</span>
              <h2>Status & access</h2>
              <p className="admin-workspace-sub" style={{ marginTop: 6 }}>
                Quick read on the API and how the browser is allowed to change sources. For feeds and keywords, use the Sources tab.
              </p>
            </div>

            <div className="admin-block">
              <span className="field-lbl">Refresh status</span>
              <p className="connector-type-hint">
                Pulls latest source counts and re-checks the live <code className="mono-pill">/api/health</code> endpoint.
              </p>
              <div className="admin-panel-ft admin-panel-ft--split" style={{ marginTop: 8 }}>
                <button
                  type="button"
                  className="btn-primary"
                  onClick={() =>
                    void Promise.all([
                      apiGet<Record<string, unknown>>("/api/health").then(setHealth),
                      overviewMutate(),
                    ])
                  }
                >
                  Refresh
                </button>
              </div>
            </div>

            {overview && (
              <div className="admin-block">
                <span className="field-lbl">Snapshot</span>
                <div className="health-grid">
                  <div className="health-tile">
                    <span className="field-lbl">Sources</span>
                    <div className="health-val">{overview.kpis.connectors_total}</div>
                  </div>
                  <div className="health-tile">
                    <span className="field-lbl">Source errors</span>
                    <div className="health-val">{overview.kpis.connectors_error}</div>
                  </div>
                  <div className="health-tile">
                    <span className="field-lbl">Signals total</span>
                    <div className="health-val">{overview.kpis.signals_total ?? "—"}</div>
                  </div>
                  <div className="health-tile">
                    <span className="field-lbl">Signals 24h</span>
                    <div className="health-val">{overview.kpis.signals_last_24h ?? "—"}</div>
                  </div>
                  <div className="health-tile">
                    <span className="field-lbl">Unclassified</span>
                    <div className="health-val">{overview.kpis.signals_unclassified ?? "—"}</div>
                  </div>
                  <div className="health-tile">
                    <span className="field-lbl">LLM provider</span>
                    <div className="health-val">{overview.kpis.active_provider ?? "—"}</div>
                  </div>
                  <div className="health-tile">
                    <span className="field-lbl">LLM model</span>
                    <div className="health-val">{overview.kpis.active_model ?? "—"}</div>
                  </div>
                </div>
                {overview.alerts.length > 0 && (
                  <div className="alerts-list">
                    {overview.alerts.map((a, idx) => (
                      <div key={idx} className={`alert-item alert-${a.level}`}>
                        {a.message}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {health && (
              <div className="admin-block">
                <span className="field-lbl">Live health response</span>
                <div className="health-grid">
                  <div className="health-tile">
                    <span className="field-lbl">API</span>
                    <div className="health-val">{String(health.status)}</div>
                  </div>
                  <div className="health-tile">
                    <span className="field-lbl">Database</span>
                    <div className="health-val">{String(health.db)}</div>
                  </div>
                  <div className="health-tile">
                    <span className="field-lbl">Provider</span>
                    <div className="health-val">{String(health.active_provider ?? "none")}</div>
                  </div>
                  <div className="health-tile">
                    <span className="field-lbl">Model</span>
                    <div className="health-val">{String(health.active_model ?? "none")}</div>
                  </div>
                </div>
              </div>
            )}

            {healthInfo?.admin_auth_required ? (
              <div className="admin-form-grid admin-block">
                <label className="field field--wide">
                  <span className="field-lbl">Legacy admin token in this browser</span>
                  <p className="connector-type-hint">
                    The server is running with <code className="mono-pill">ADMIN_TOKEN</code>. Prefer signing in with{" "}
                    <code className="mono-pill">OPERATOR_USERNAME</code> / <code className="mono-pill">OPERATOR_PASSWORD</code> on the
                    Setup gate; this field is the older paste-the-secret flow.
                  </p>
                  <input
                    type="password"
                    placeholder="Same value as server ADMIN_TOKEN"
                    value={adminTokenInput}
                    onChange={(e) => setAdminTokenInput(e.target.value)}
                  />
                </label>
                <div className="field">
                  <span className="field-lbl">Save</span>
                  <button type="button" className="btn-secondary" onClick={saveAdminToken}>
                    Save token
                  </button>
                </div>
                <div className="field field--wide">
                  <span className="field-lbl">Owner session</span>
                  <p className="connector-type-hint">Clear operator login and legacy browser token from this browser.</p>
                  <button type="button" className="btn-secondary" onClick={() => clearOwnerSetupSession()}>
                    Sign out of setup
                  </button>
                </div>
              </div>
            ) : (
              <div className="admin-block">
                <span className="field-lbl">Mutations</span>
                <p className="connector-type-hint">
                  This server is not using <code className="mono-pill">ADMIN_TOKEN</code>, so the browser does not need a token to add
                  sources, edit keywords, or poll.
                </p>
              </div>
            )}

            <div className="admin-block">
              <span className="field-lbl">Maintenance</span>
              <p className="connector-type-hint">
                <strong>Reset poll status</strong> clears last poll time and message on every source. It does not delete sources or
                keywords. You need a short reason; it is stored in the audit log.
              </p>
              <div className="provider-list admin-sublist" style={{ marginTop: 8 }}>
                <article className="provider-row provider-row--danger">
                  <div className="provider-row-main">
                    <div className="provider-name provider-name--sm">Reset all sources’ poll metadata</div>
                    <div className="provider-row-actions">
                      <button
                        type="button"
                        className="btn-secondary"
                        disabled={!canMutateSystem}
                        onClick={() => setResetPollsModal({ open: true, reason: "" })}
                      >
                        Reset polls…
                      </button>
                    </div>
                  </div>
                </article>
                <article className="provider-row provider-row--danger" style={{ marginTop: 8 }}>
                  <div className="provider-row-main">
                    <div className="provider-name provider-name--sm">Delete all stored signals</div>
                    <div className="provider-row-actions">
                      <button
                        type="button"
                        className="btn-secondary"
                        disabled={!canMutateSystem}
                        onClick={() => setClearSignalsModal({ open: true, reason: "" })}
                      >
                        Clear signals…
                      </button>
                    </div>
                  </div>
                </article>
              </div>
            </div>

          </section>
        )}

        {tab === "blog" && showBlogTab ? (
          <section className="admin-panel">
            <div className="admin-panel-hd">
              <span className="panel-kicker">Content</span>
              <h2>Posts &amp; comments</h2>
              <p className="admin-workspace-sub" style={{ marginTop: 6 }}>
                Markdown articles appear on <strong>/blog</strong>. Reader comments use Utterances (configure{" "}
                <code className="mono-pill">VITE_UTTERANCES_REPO</code> on the web image build).
              </p>
            </div>
            <BlogAdminPanel />
          </section>
        ) : null}

        {tab === "audit" && showAuditTab ? (
          <section className="admin-panel admin-panel--list">
            <div className="admin-panel-hd">
              <span className="panel-kicker">History</span>
              <h2>Audit events</h2>
            </div>
            <p className="connector-type-hint" style={{ marginBottom: 12 }}>
              Latest {audit?.length ?? 0} entries from the server (users, access requests, polls, connector edits, maintenance, provider changes).
            </p>
            <div className="provider-list admin-sublist">
              {(audit || []).map((e) => (
                <article key={e.id} className="provider-row">
                  <div className="provider-row-main">
                    <div>
                      <div className="provider-name provider-name--sm">{e.message}</div>
                      <div className="provider-meta">
                        <span>{e.entity_type}</span>
                        <span>{e.action}</span>
                        {(() => {
                          const meta = parseAuditMetadata(e.metadata_json);
                          const actor = typeof meta.actor === "string" ? meta.actor : "";
                          return actor ? <span>actor: {actor}</span> : null;
                        })()}
                      </div>
                    </div>
                    <span className="mono-pill">{new Date(e.created_at).toLocaleString()}</span>
                  </div>
                </article>
              ))}
              {(!audit || audit.length === 0) && <p className="rp-muted">No audit events yet.</p>}
            </div>
          </section>
        ) : null}

        {tab === "users" && showUsersTab ? (
          <div className="admin-users-tab">
            <UserAdminPanel />
            {canMutateSystem && healthInfo?.user_auth_enabled ? (
              <section className="admin-panel" style={{ marginTop: 18 }}>
                <div className="admin-panel-hd">
                  <span className="panel-kicker">Invites</span>
                  <h2>Access requests</h2>
                  <p className="admin-workspace-sub" style={{ marginTop: 6 }}>
                    Request access submissions are stored in the database and managed here (approve/reject/invite).
                  </p>
                </div>
                <AccessRequestsAdmin />
              </section>
            ) : null}
          </div>
        ) : null}
      </div>
      {deleteConnectorModal.open && (
        <div
          className="modal-overlay"
          role="presentation"
          onClick={() => setDeleteConnectorModal({ open: false, id: "", name: "" })}
        >
          <div className="modal-card" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
            <h3>Delete source</h3>
            <p>Remove “{deleteConnectorModal.name}”? Keywords and run history for this source are removed with it.</p>
            <div className="modal-actions">
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setDeleteConnectorModal({ open: false, id: "", name: "" })}
              >
                No
              </button>
              <button
                type="button"
                className="btn-primary"
                onClick={() => {
                  void deleteConnectorRow(deleteConnectorModal.id);
                  setDeleteConnectorModal({ open: false, id: "", name: "" });
                }}
              >
                Yes, delete
              </button>
            </div>
          </div>
        </div>
      )}
      {deleteModal.open && (
        <div className="modal-overlay" role="presentation" onClick={() => setDeleteModal({ open: false, providerId: "", providerName: "" })}>
          <div className="modal-card" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
            <h3>Delete Provider</h3>
            <p>
              Are you sure you want to delete <strong>{deleteModal.providerName}</strong>? This cannot be undone.
            </p>
            <div className="modal-actions">
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setDeleteModal({ open: false, providerId: "", providerName: "" })}
              >
                No
              </button>
              <button
                type="button"
                className="btn-primary"
                onClick={() => {
                  void deleteProvider(deleteModal.providerId);
                  setDeleteModal({ open: false, providerId: "", providerName: "" });
                }}
              >
                Yes, delete
              </button>
            </div>
          </div>
        </div>
      )}
      {resetPollsModal.open && (
        <div
          className="modal-overlay"
          role="presentation"
          onClick={() => setResetPollsModal({ open: false, reason: "" })}
        >
          <div className="modal-card" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
            <h3>Reset poll status</h3>
            <p>This clears last poll time and status on every source.</p>
            <label className="field field--wide" style={{ marginTop: 12 }}>
              <span className="field-lbl">Reason (required for audit)</span>
              <input
                value={resetPollsModal.reason}
                onChange={(e) => setResetPollsModal((prev) => ({ ...prev, reason: e.target.value }))}
                placeholder="Enter reason"
              />
            </label>
            <div className="modal-actions">
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setResetPollsModal({ open: false, reason: "" })}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn-primary"
                disabled={!resetPollsModal.reason.trim()}
                onClick={() => {
                  const reason = resetPollsModal.reason.trim();
                  if (!reason) return;
                  void resetPolls(reason);
                  setResetPollsModal({ open: false, reason: "" });
                }}
              >
                Confirm
              </button>
            </div>
          </div>
        </div>
      )}
      {clearSignalsModal.open && (
        <div
          className="modal-overlay"
          role="presentation"
          onClick={() => setClearSignalsModal({ open: false, reason: "" })}
        >
          <div className="modal-card" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
            <h3>Clear all signals</h3>
            <p>Permanently deletes every stored signal. Qdrant vectors are not purged in this MVP build—re-sync or reset Qdrant manually if needed.</p>
            <label className="field field--wide" style={{ marginTop: 12 }}>
              <span className="field-lbl">Reason (required for audit)</span>
              <input
                value={clearSignalsModal.reason}
                onChange={(e) => setClearSignalsModal((prev) => ({ ...prev, reason: e.target.value }))}
                placeholder="Enter reason"
              />
            </label>
            <div className="modal-actions">
              <button type="button" className="btn-secondary" onClick={() => setClearSignalsModal({ open: false, reason: "" })}>
                Cancel
              </button>
              <button
                type="button"
                className="btn-primary"
                disabled={!clearSignalsModal.reason.trim()}
                onClick={() => {
                  const reason = clearSignalsModal.reason.trim();
                  if (!reason) return;
                  void clearAllSignals(reason);
                  setClearSignalsModal({ open: false, reason: "" });
                }}
              >
                Confirm
              </button>
            </div>
          </div>
        </div>
      )}
      {providerConnectModal.open && (
        <div
          className="modal-overlay"
          role="presentation"
          onClick={() => {
            if (providerConnectModal.stage === "connecting" || providerConnectModal.stage === "testing") return;
            setProviderConnectModal((prev) => ({ ...prev, open: false }));
          }}
        >
          <div className="modal-card provider-connect-modal" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
            <div className={`provider-connect-icon provider-connect-icon--${providerConnectModal.stage}`} aria-hidden="true">
              {providerConnectModal.stage === "success" ? "✓" : providerConnectModal.stage === "error" ? "!" : "•"}
            </div>
            <h3>{providerConnectModal.title}</h3>
            <p>{providerConnectModal.detail}</p>
            {providerConnectModal.stage === "connecting" || providerConnectModal.stage === "testing" ? (
              <p className="connector-type-hint" style={{ marginTop: 10 }}>
                Please wait — this can take a few seconds.
              </p>
            ) : (
              <div className="modal-actions">
                <button
                  type="button"
                  className="btn-primary"
                  onClick={() => setProviderConnectModal((prev) => ({ ...prev, open: false }))}
                >
                  Close
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
