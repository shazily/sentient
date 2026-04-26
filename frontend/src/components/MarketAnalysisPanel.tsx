import { useCallback, useEffect, useMemo, useState, type CSSProperties } from "react";
import { apiGetNoCache, apiPostWithStatus, buildAuthHeaders } from "../api";
import { MapMarkdown } from "./MapMarkdown";

type PanelPhase = "config" | "progress" | "results" | "error";
type Decision = Record<string, unknown>;

const PROGRESS_STEPS = [
  "Fundamentals Analyst",
  "News Analyst",
  "Technical Analyst",
  "Sentiment Analyst",
  "Bull/Bear Researchers",
  "Trader Agent",
  "Risk Manager",
  "Portfolio Manager",
];

const PROGRESS_HINTS = [
  "Loading context and fetching recent market signals…",
  "Running specialist agents and gathering evidence…",
  "Cross-checking conflicts and debating scenarios…",
  "Building a risk-aware final recommendation…",
];

function inferVerdict(decision: Decision, isComplete: boolean): "BUY" | "SELL" | "HOLD" | null {
  const direct = String(decision.action ?? decision.decision ?? decision.signal ?? "").trim().toUpperCase();
  if (direct === "BUY" || direct === "SELL" || direct === "HOLD") return direct;
  if (!isComplete) return null;
  const blob = JSON.stringify(decision).toUpperCase();
  if (blob.includes(" SELL")) return "SELL";
  if (blob.includes(" HOLD")) return "HOLD";
  return "BUY";
}

function decisionText(decision: Decision, keys: string[]): string {
  for (const key of keys) {
    const val = decision[key];
    if (typeof val === "string" && val.trim()) return val.trim();
  }
  return "";
}

function readStringRecord(obj: unknown): Record<string, string> {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    if (typeof v === "string" && v.trim()) out[k] = v.trim();
  }
  return out;
}

/** Raw analyst report strings, including empty (used to tell pending vs ready). */
function readAnalystReportRaw(obj: unknown): Record<string, string> {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    if (typeof v === "string") out[k] = v;
  }
  return out;
}

/** Map UI analyst toggles to backend keys (see market_agent._normalize_mcp_analysts). */
function readStringArray(val: unknown): string[] {
  if (!Array.isArray(val)) return [];
  return val
    .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
    .map((x) => x.trim());
}

function expectedMcpAnalystKeys(payload: string[]): string[] {
  const map: Record<string, string> = {
    fundamentals: "fundamentals",
    market: "technical",
    news: "news",
    social: "news",
  };
  const out: string[] = [];
  for (const x of payload) {
    const k = map[x] || "";
    if (k && !out.includes(k)) out.push(k);
  }
  return out.length ? out : ["fundamentals", "news"];
}

function formatAnalystTitle(key: string): string {
  if (!key) return "";
  return key
    .replace(/_/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

/** Live-output rows on the progress screen — must match `liveOutputHasReadyText` for the results transition. */
function buildLiveReportRows(d: Decision | null) {
  const ar = readStringRecord(d?.analyst_reports);
  const keys = Object.keys(ar);
  if (keys.length) {
    return keys.map((k) => ({
      key: k,
      label: formatAnalystTitle(k),
      text: ar[k] || "",
    }));
  }
  return [
    { key: "fundamentals_report", label: "Fundamentals", text: decisionText(d || {}, ["fundamentals_report"]) },
    { key: "news_report", label: "News", text: decisionText(d || {}, ["news_report"]) },
    { key: "technical_report", label: "Technical", text: decisionText(d || {}, ["technical_report", "market_report"]) },
    { key: "sentiment_report", label: "Sentiment", text: decisionText(d || {}, ["sentiment_report"]) },
    { key: "debate_resolution", label: "Debate", text: decisionText(d || {}, ["debate_resolution", "investment_plan"]) },
    { key: "raw", label: "Recommendation", text: decisionText(d || {}, ["raw", "final_trade_decision"]) },
  ];
}

/** True when at least one meaningful piece of streamed data is present — then we may show the results layout. */
function liveOutputHasReadyText(d: Decision | null | undefined): boolean {
  if (!d) return false;
  if (readStringArray(d.bull_arguments).length > 0 || readStringArray(d.bear_arguments).length > 0) return true;
  if (buildLiveReportRows(d).some((row) => (row.text || "").replace(/\s+/g, " ").trim().length > 0)) {
    return true;
  }
  for (const v of Object.values(readAnalystReportRaw(d.analyst_reports))) {
    if (typeof v === "string" && v.replace(/\s+/g, " ").trim().length > 0) return true;
  }
  return false;
}

function scoreBarKind(raw: string): "bull" | "bear" | "neu" {
  const s = (raw || "").toLowerCase().trim();
  if (/\b(bullish|tailwind)\b/.test(s) || /\bpositive\b/.test(s)) return "bull";
  if (/\b(bearish|headwind)\b/.test(s) || /\bnegative\b/.test(s)) return "bear";
  if (/\bneutral\b/.test(s) || /\bmixed\b/.test(s)) return "neu";
  if (s.includes("bull")) return "bull";
  if (s.includes("bear")) return "bear";
  return "neu";
}

function scoreBadgeClass(raw: string): "bull" | "bear" | "neu" {
  return scoreBarKind(raw);
}

function capitalizeWords(s: string): string {
  const t = (s || "").trim();
  if (!t) return "—";
  return t[0]!.toUpperCase() + t.slice(1).toLowerCase();
}

export type MarketAnalysisPanelProps = {
  initialTicker: string;
  modelOptions: string[];
  defaultQuickModel: string;
  defaultDeepModel: string;
  llmProvider: string;
  allowModelOverride: boolean;
  onClose: () => void;
  onComplete: () => void;
};

export function MarketAnalysisPanel({
  initialTicker,
  modelOptions,
  defaultQuickModel,
  defaultDeepModel,
  llmProvider,
  allowModelOverride,
  onClose,
  onComplete,
}: MarketAnalysisPanelProps) {
  const [phase, setPhase] = useState<PanelPhase>("config");
  const [ticker, setTicker] = useState(initialTicker.trim().toUpperCase());
  const [analysisDate, setAnalysisDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [analystFund, setAnalystFund] = useState(true);
  const [analystNews, setAnalystNews] = useState(true);
  const [analystTech, setAnalystTech] = useState(true);
  const [analystSocial, setAnalystSocial] = useState(false);
  const [depth, setDepth] = useState<"shallow" | "medium" | "deep">("medium");
  const [quickModel, setQuickModel] = useState(defaultQuickModel);
  const [deepModel, setDeepModel] = useState(defaultDeepModel);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const [decision, setDecision] = useState<Decision | null>(null);
  const [liveDecision, setLiveDecision] = useState<Decision | null>(null);
  const [expandedReports, setExpandedReports] = useState<Record<string, boolean>>({});
  const [progressIndex, setProgressIndex] = useState(0);

  useEffect(() => {
    setTicker(initialTicker.trim().toUpperCase());
  }, [initialTicker]);

  const opts = useMemo(() => {
    const o = [...new Set(modelOptions.map((x) => x.trim()).filter(Boolean))];
    return o.length ? o : [defaultQuickModel].filter(Boolean);
  }, [modelOptions, defaultQuickModel]);

  useEffect(() => {
    if (!opts.length) return;
    if (!opts.includes(quickModel)) setQuickModel(opts[0]!);
  }, [opts, quickModel]);

  useEffect(() => {
    if (!opts.length) return;
    if (!opts.includes(deepModel)) setDeepModel(opts[0]!);
  }, [opts, deepModel]);

  const analystsPayload = useMemo(() => {
    const a: string[] = [];
    if (analystFund) a.push("fundamentals");
    if (analystNews) a.push("news");
    if (analystTech) a.push("market");
    if (analystSocial) a.push("social");
    return a.length ? a : ["market", "social", "news", "fundamentals"];
  }, [analystFund, analystNews, analystTech, analystSocial]);

  const goToConfig = useCallback(() => {
    setDecision(null);
    setLiveDecision(null);
    setExpandedReports({});
    setErrMsg(null);
    setProgressIndex(0);
    setPhase("config");
  }, []);

  const pollJob = useCallback(
    async (jid: string) => {
      const streamAbort = new AbortController();
      let streamFailed = false;
      const consumeStream = async () => {
        const res = await fetch(`/api/market/analyse/${encodeURIComponent(jid)}/events`, {
          method: "GET",
          headers: {
            ...buildAuthHeaders(),
            Accept: "text/event-stream",
            "Cache-Control": "no-cache, no-store, max-age=0",
            Pragma: "no-cache",
          },
          cache: "no-store",
          signal: streamAbort.signal,
        });
        if (!res.ok || !res.body) throw new Error(`Stream unavailable (${res.status})`);
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buf = "";
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          const blocks = buf.split("\n\n");
          buf = blocks.pop() || "";
          for (const block of blocks) {
            const line = block
              .split("\n")
              .find((l) => l.startsWith("data:"));
            if (!line) continue;
            const raw = line.slice(5).trim();
            if (!raw) continue;
            let payload: { status?: string; decision?: Decision; error?: string };
            try {
              payload = JSON.parse(raw) as { status?: string; decision?: Decision; error?: string };
            } catch {
              continue;
            }
            const stStatus = String(payload.status || "");
            if (payload.decision && typeof payload.decision === "object") {
              setLiveDecision(payload.decision);
              if (stStatus !== "complete" && stStatus !== "failed" && liveOutputHasReadyText(payload.decision)) {
                setPhase((p) => (p === "progress" ? "results" : p));
              }
            }
            if (stStatus === "complete") {
              const resolvedDecision =
                payload.decision && typeof payload.decision === "object"
                  ? payload.decision
                  : ({ raw: String(payload.decision ?? "") } as Decision);
              setLiveDecision(resolvedDecision);
              setDecision(resolvedDecision);
              setPhase("results");
              onComplete();
              return true;
            }
            if (stStatus === "failed") {
              setErrMsg(payload.error || "Analysis failed");
              setPhase("error");
              return true;
            }
          }
        }
        return false;
      };
      try {
        const finished = await consumeStream();
        if (finished) return;
      } catch {
        streamFailed = true;
      }
      if (!streamFailed) return;

      const max = 100;
      for (let i = 0; i < max; i += 1) {
        await new Promise((r) => setTimeout(r, 3000));
        const st = await apiGetNoCache<{ status: string; decision?: Decision; error?: string }>(
          `/api/market/analyse/${encodeURIComponent(jid)}`,
        );
        if (st.status === "complete") {
          const resolvedDecision =
            st.decision && typeof st.decision === "object" ? st.decision : ({ raw: String(st.decision ?? "") } as Decision);
          setLiveDecision(resolvedDecision);
          setDecision(resolvedDecision);
          setPhase("results");
          onComplete();
          return;
        }
        if (st.status === "failed") {
          setErrMsg(st.error || "Analysis failed");
          setPhase("error");
          return;
        }
        if (st.decision && typeof st.decision === "object") {
          setLiveDecision(st.decision);
          if (st.status === "running" && liveOutputHasReadyText(st.decision)) {
            setPhase((p) => (p === "progress" ? "results" : p));
          }
        }
        if (st.status !== "queued" && st.status !== "running") {
          setErrMsg(`Unexpected analysis status: ${st.status}`);
          setPhase("error");
          return;
        }
      }
      streamAbort.abort();
      setErrMsg("Timed out waiting for analysis.");
      setPhase("error");
    },
    [onComplete],
  );

  const runAnalysis = useCallback(async () => {
    setErrMsg(null);
    setDecision(null);
    setLiveDecision(null);
    setProgressIndex(0);
    const t = ticker.trim().toUpperCase();
    if (!t) {
      setErrMsg("Enter a ticker symbol.");
      return;
    }
    setPhase("progress");
    try {
      const depthRounds = depth === "shallow" ? 1 : depth === "deep" ? 3 : 2;
      const { status, data } = await apiPostWithStatus<Record<string, unknown>>(`/api/market/analyse`, {
        ticker: t,
        analysis_date: analysisDate,
        llm_provider: llmProvider,
        debate_rounds: depthRounds,
        analysts: analystsPayload,
        quick_think_llm: allowModelOverride ? quickModel || null : null,
        deep_think_llm: allowModelOverride ? deepModel || null : null,
      });
      const jid = typeof data.job_id === "string" ? data.job_id : "";
      if (status === 202 && jid) {
        setLiveDecision((prev) => ({
          ...(typeof prev === "object" && prev ? prev : {}),
          _partial: true,
          _stage: "Queued — waiting for worker…",
          ticker: t,
        }));
        await pollJob(jid);
        return;
      }
      setErrMsg("Unexpected response from server.");
      setPhase("error");
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : "Request failed");
      setPhase("error");
    }
  }, [
    allowModelOverride,
    analysisDate,
    analystsPayload,
    deepModel,
    depth,
    llmProvider,
    pollJob,
    quickModel,
    ticker,
  ]);

  const liveStage = String((liveDecision || {})["_stage"] || "").trim();

  const liveReportEntries = useMemo(() => buildLiveReportRows(liveDecision), [liveDecision]);

  useEffect(() => {
    if (phase !== "progress") return;
    const id = setInterval(() => {
      setProgressIndex((i) => (i < PROGRESS_STEPS.length - 1 ? i + 1 : i));
    }, 10_000);
    return () => clearInterval(id);
  }, [phase]);

  useEffect(() => {
    if (phase !== "progress") return;
    if (liveOutputHasReadyText(liveDecision)) setPhase("results");
  }, [phase, liveDecision]);

  const progressPercent = Math.min(10 + progressIndex * 9, 92);
  const progressHint = PROGRESS_HINTS[Math.min(progressIndex, PROGRESS_HINTS.length - 1)]!;
  const currentAgent = PROGRESS_STEPS[Math.min(progressIndex, PROGRESS_STEPS.length - 1)] ?? "Analysts";
  const waitingAtFinalAgent = progressIndex >= PROGRESS_STEPS.length - 1;

  const isComplete = decision !== null;
  const displayDecision = useMemo((): Decision | null => decision ?? liveDecision, [decision, liveDecision]);
  const decisionAction = inferVerdict(displayDecision || {}, isComplete);
  const decisionBlob = useMemo(() => (decision ? JSON.stringify(decision, null, 2) : ""), [decision]);

  const analystScoreEntries = useMemo(() => {
    const scores = readStringRecord(displayDecision?.analyst_scores);
    const expected = expectedMcpAnalystKeys(analystsPayload);
    if (Object.keys(scores).length > 0) {
      return Object.entries(scores).map(([key, value]) => ({
        key,
        label: formatAnalystTitle(key),
        value,
        kind: scoreBarKind(value),
        pending: false,
      }));
    }
    if (!isComplete) {
      return expected.map((key) => ({
        key,
        label: formatAnalystTitle(key),
        value: "",
        kind: "neu" as const,
        pending: true,
      }));
    }
    return [];
  }, [displayDecision, analystsPayload, isComplete]);

  const analystReportEntries = useMemo(() => {
    const raw = readAnalystReportRaw(displayDecision?.analyst_reports);
    const scoreMap = readStringRecord(displayDecision?.analyst_scores);
    const expected = expectedMcpAnalystKeys(analystsPayload);
    const keys = isComplete
      ? [...new Set([...expected, ...Object.keys(readAnalystReportRaw(displayDecision?.analyst_reports))])]
      : expected;
    return keys.map((key) => {
      const body = (raw[key] ?? "").trim();
      return {
        key,
        title: formatAnalystTitle(key),
        body,
        scoreRaw: scoreMap[key] || (!isComplete ? "…" : ""),
        pending: !body,
      };
    });
  }, [displayDecision, analystsPayload, isComplete]);

  const bullArgs = useMemo(() => readStringArray(displayDecision?.bull_arguments), [displayDecision]);
  const bearArgs = useMemo(() => readStringArray(displayDecision?.bear_arguments), [displayDecision]);
  const keyRisks = useMemo(() => readStringArray(displayDecision?.key_risks), [displayDecision]);

  const resultTicker = String((displayDecision || {}).ticker || ticker).toUpperCase();
  const resultDate = String((displayDecision || {}).date || analysisDate).slice(0, 10);
  const reasoning = decisionText(displayDecision || {}, ["reasoning", "summary", "thesis", "analysis"]);
  const confidenceRaw = String((displayDecision || {}).confidence || "").trim() || (isComplete ? "—" : "…");
  const riskLevelRaw = String((displayDecision || {}).risk_level || "").trim() || (isComplete ? "—" : "…");

  const heroVerdictTheme =
    decisionAction === null && !isComplete ? "pending" : decisionAction === "BUY" ? "buy" : decisionAction === "SELL" ? "sell" : "hold";
  const verdictClass =
    decisionAction === "BUY" ? "buy" : decisionAction === "SELL" ? "sell" : decisionAction === "HOLD" ? "hold" : "hold";

  const barFillStyle = (kind: "bull" | "bear" | "neu", pending: boolean): CSSProperties => {
    if (pending) return { width: "22%", background: "var(--s3)", border: "1px solid var(--b1)" };
    if (kind === "bull") return { width: "100%", background: "var(--green)", border: "1px solid var(--gbd)" };
    if (kind === "bear") return { width: "100%", background: "var(--red)", border: "1px solid var(--rbd)" };
    return { width: "100%", background: "var(--a)", border: "1px solid var(--abd)" };
  };

  const executiveSummary = reasoning.trim()
    ? reasoning
    : !isComplete
      ? "Analysts are running; the executive summary will appear with the final portfolio recommendation."
      : "—";

  if (phase === "config" || phase === "error") {
    return (
      <div className="map-panel">
        <div className="map-panel-hd">
          <span>Market Analysis</span>
          <button type="button" className="map-panel-x" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>
        {errMsg && phase === "error" ? (
          <div className="map-err" role="alert">
            {errMsg}
            <button type="button" className="map-retry" onClick={() => goToConfig()}>
              Retry
            </button>
          </div>
        ) : null}
        <div className="map-form-row map-form-row--2">
          <label className="map-field">
            <span>Ticker</span>
            <input className="map-in" value={ticker} onChange={(e) => setTicker(e.target.value.toUpperCase())} />
          </label>
          <label className="map-field">
            <span>Analysis date</span>
            <input className="map-in" type="date" value={analysisDate} onChange={(e) => setAnalysisDate(e.target.value)} />
          </label>
        </div>
        <div className="map-field">
          <span>Analyst team</span>
          <div className="map-check-grid">
            <label>
              <input type="checkbox" checked={analystFund} onChange={(e) => setAnalystFund(e.target.checked)} /> Fundamentals
            </label>
            <label>
              <input type="checkbox" checked={analystNews} onChange={(e) => setAnalystNews(e.target.checked)} /> News
            </label>
            <label>
              <input type="checkbox" checked={analystTech} onChange={(e) => setAnalystTech(e.target.checked)} /> Technical
            </label>
            <label>
              <input type="checkbox" checked={analystSocial} onChange={(e) => setAnalystSocial(e.target.checked)} /> Social
            </label>
          </div>
        </div>
        <div className="map-field">
          <span>Research depth</span>
          <div className="map-depth">
            {(["shallow", "medium", "deep"] as const).map((d) => (
              <label key={d} className="map-depth-opt">
                <input type="radio" name="depth" checked={depth === d} onChange={() => setDepth(d)} />
                {d[0]!.toUpperCase() + d.slice(1)}
              </label>
            ))}
          </div>
        </div>
        {allowModelOverride ? (
          <div className="map-field">
            <span>Models</span>
            {opts.length === 0 ? (
              <p className="map-muted">Configure an active LLM provider in Admin → Models so model names appear here.</p>
            ) : (
              <div className="map-model-row">
                <label>
                  Quick thinking
                  <select className="map-select" value={quickModel} onChange={(e) => setQuickModel(e.target.value)}>
                    {opts.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Deep thinking
                  <select className="map-select" value={deepModel} onChange={(e) => setDeepModel(e.target.value)}>
                    {opts.map((m) => (
                      <option key={`d-${m}`} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            )}
          </div>
        ) : (
          <div className="map-field">
            <span>Model (fixed by admin)</span>
            <p className="map-muted">This capability uses the active model configured by an administrator.</p>
          </div>
        )}
        <div className="map-actions">
          <button type="button" className="map-run" disabled={opts.length === 0} onClick={() => void runAnalysis()}>
            Run analysis
          </button>
          <span className="map-est">Est. ~60 seconds</span>
        </div>
      </div>
    );
  }

  if (phase === "progress") {
    return (
      <div className="map-panel map-panel--progress">
        <div className="map-panel-hd">
          <span>Market Analysis</span>
          <button type="button" className="map-panel-x" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>
        <div className="map-progress-workspace">
          <div className="map-progress-hero">
            <div className="map-progress-hero-top">
              <span className="map-spinner" aria-hidden />
              <div className="map-progress-hero-copy">
                <p className="map-progress-title">Analysing {ticker}</p>
                <p className="map-progress-sub">
                  {waitingAtFinalAgent ? `${currentAgent} — still running` : `${currentAgent} — in progress`}
                </p>
              </div>
            </div>
            <div
              className="map-progress-track"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={progressPercent}
            >
              <div className="map-progress-fill" style={{ width: `${progressPercent}%` }} />
            </div>
            <p className="map-progress-hint">{progressHint}</p>
            {liveStage ? <p className="map-progress-hint map-progress-live">Stage: {liveStage}</p> : null}
          </div>

          <div className="map-progress-columns">
            <aside className="map-progress-sidebar" aria-label="Analysis pipeline">
              <div className="map-progress-side-title">Pipeline</div>
              <ul className="map-steps map-steps--list">
                {PROGRESS_STEPS.map((step, idx) => (
                  <li key={step} className={`map-step ${idx < progressIndex ? "done" : idx === progressIndex ? "run" : ""}`}>
                    <span className="map-step-ic" aria-hidden>
                      {idx < progressIndex ? "✓" : idx === progressIndex ? "⟳" : "○"}
                    </span>
                    <span className="map-step-txt">{step}</span>
                  </li>
                ))}
              </ul>
            </aside>
            <section className="map-progress-main">
              <h3 className="map-h3 map-h3--tight">Live outputs</h3>
              <p className="map-muted map-progress-live-hint">
                Snippets appear as each specialist finishes. Full detail opens in the results view once data starts
                streaming.
              </p>
              <div className="map-analyst-grid map-analyst-grid--dense">
                {liveReportEntries.map((row) => {
                  const txt = (row.text || "").replace(/\s+/g, " ").trim();
                  const ready = txt.length > 0;
                  return (
                    <div key={row.key} className="map-acard map-acard--live">
                      <div className="map-acard-hd">
                        <span className="map-acard-title">{row.label}</span>
                        <span className={`map-acard-badge map-acard-badge--${ready ? "bull" : "neu"}`}>
                          {ready ? "ready" : "…"}
                        </span>
                      </div>
                      <p className="map-acard-txt">{ready ? `${txt.slice(0, 320)}${txt.length > 320 ? "…" : ""}` : "Waiting…"}</p>
                    </div>
                  );
                })}
              </div>
            </section>
          </div>
          <p className="map-muted map-progress-footer">
            Typical run 2–8 minutes depending on model load. Quick: {quickModel || "—"} · Deep: {deepModel || "—"}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="map-panel map-panel--results" data-ma-complete={isComplete ? "true" : "false"}>
      <div className="map-panel-hd">
        <span>
          {resultTicker} · Results
        </span>
        <div className="map-panel-hd-actions">
          <button type="button" className="map-linkish" onClick={goToConfig}>
            New run
          </button>
          <button type="button" className="map-panel-x" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>
      </div>
      {!isComplete ? (
        <div className="map-streaming-bar" role="status">
          <span className="map-spinner map-spinner--sm" aria-hidden />
          <span>Updating as agents complete — {liveStage || "running specialists"}</span>
        </div>
      ) : null}

      {/* 1. Decision hero */}
      <div className={`map-hero verdict-${heroVerdictTheme}`}>
        <div className={`map-verdict ${decisionAction === null ? "pending" : verdictClass}`}>
          {decisionAction === null ? (
            <div className="map-verdict-pending" role="status" aria-label="Verdict loading">
              <span className="map-spinner map-spinner--sm" aria-hidden />
            </div>
          ) : (
            <span className="map-verdict-word">{decisionAction}</span>
          )}
        </div>
        <div className="map-hero-mid">
          <span className="map-hero-ticker">{resultTicker}</span>
          <span className="map-hero-date">{resultDate}</span>
          <div className="map-hero-summary">
            <MapMarkdown content={executiveSummary} className="map-md map-md--hero" />
          </div>
          <div className="map-hero-pills">
            <span className="map-hero-pill map-hero-pill--neu">Confidence: {capitalizeWords(confidenceRaw)}</span>
            <span className="map-hero-pill map-hero-pill--neu">Risk: {capitalizeWords(riskLevelRaw)}</span>
          </div>
        </div>
      </div>

      {/* 2. Analyst scores */}
      <section className="map-section">
        <h3 className="map-h3">Analyst scores</h3>
        {analystScoreEntries.length === 0 ? (
          <p className="map-muted">No analyst scores in this result.</p>
        ) : (
          <div className="map-bars">
            {analystScoreEntries.map((row) => (
              <div
                key={row.key}
                className={`map-bar-row map-bar-row--scores${row.pending ? " map-bar-row--pending" : ""}`}
              >
                <span className="map-bar-lbl">{row.label}</span>
                <div className="map-bar-track">
                  <div
                    className="map-bar-fill map-bar-fill--sentiment"
                    style={barFillStyle(row.kind, row.pending)}
                  />
                </div>
                <span className="map-bar-num map-bar-num--cap">{row.pending ? "…" : row.value}</span>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* 3. Analyst reports */}
      <section className="map-section">
        <h3 className="map-h3">Analyst reports</h3>
        {analystReportEntries.length === 0 ? (
          <p className="map-muted">No analyst reports in this result.</p>
        ) : (
          <div className="map-report-list">
            {analystReportEntries.map((rep) => {
              const open = !!expandedReports[rep.key];
              const badge = rep.scoreRaw.trim() && rep.scoreRaw !== "…" ? scoreBadgeClass(rep.scoreRaw) : "neu";
              return (
                <div key={rep.key} className="map-report-card">
                  <button
                    type="button"
                    className="map-report-card-hd"
                    aria-expanded={open}
                    onClick={() => setExpandedReports((p) => ({ ...p, [rep.key]: !p[rep.key] }))}
                  >
                    <span className="map-report-card-title">
                      {rep.title}
                      {rep.pending ? <span className="map-inline-wait" aria-label="In progress" /> : null}
                    </span>
                    <span className={`map-acard-badge map-acard-badge--${badge}`}>
                      {rep.pending ? "…" : rep.scoreRaw || "—"}
                    </span>
                    <span className="map-report-chev" aria-hidden>
                      {open ? "▾" : "▸"}
                    </span>
                  </button>
                  {open ? (
                    <div className="map-report-card-body">
                      {rep.pending ? (
                        <div className="map-skeleton-block" aria-busy="true" aria-label="Loading report">
                          <div className="map-skeleton-line" />
                          <div className="map-skeleton-line" />
                          <div className="map-skeleton-line map-skeleton-line--short" />
                        </div>
                      ) : (
                        <MapMarkdown content={rep.body} className="map-md map-md--report" />
                      )}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* 4. Bull vs bear */}
      <section className="map-section">
        <h3 className="map-h3">Bull vs bear debate</h3>
        {!bullArgs.length && !bearArgs.length && isComplete ? (
          <p className="map-muted">No bull/bear arguments in this result.</p>
        ) : (
          <div className="map-debate-columns">
            <div className="map-debate-column map-debate-column--bull">
              <div className="map-debate-column-hd">Bull case</div>
              {bullArgs.length > 0 ? (
                <div className="map-debate-md-scroll" role="region" aria-label="Bull case detail">
                  <MapMarkdown
                    className="map-md map-md--debate"
                    content={bullArgs.filter((x) => x.trim()).join("\n\n---\n\n")}
                  />
                </div>
              ) : !isComplete ? (
                <p className="map-debate-wait" role="status">
                  <span className="map-spinner map-spinner--sm" aria-hidden />
                  Waiting for debate…
                </p>
              ) : (
                <p className="map-muted">—</p>
              )}
            </div>
            <div className="map-debate-column map-debate-column--bear">
              <div className="map-debate-column-hd map-debate-column-hd--right">Bear case</div>
              {bearArgs.length > 0 ? (
                <div className="map-debate-md-scroll" role="region" aria-label="Bear case detail">
                  <MapMarkdown
                    className="map-md map-md--debate map-md--debate-bear"
                    content={bearArgs.filter((x) => x.trim()).join("\n\n---\n\n")}
                  />
                </div>
              ) : !isComplete ? (
                <p className="map-debate-wait map-debate-wait--right" role="status">
                  <span className="map-spinner map-spinner--sm" aria-hidden />
                  Waiting for debate…
                </p>
              ) : (
                <p className="map-muted map-debate-empty--right">—</p>
              )}
            </div>
          </div>
        )}
      </section>

      {/* 5. Key risks */}
      <section className="map-section">
        <h3 className="map-h3">Key risks</h3>
        {keyRisks.length === 0 ? (
          !isComplete ? (
            <p className="map-risk-pending" role="status">
              <span className="map-spinner map-spinner--sm" aria-hidden />
              Pending final portfolio recommendation
            </p>
          ) : (
            <p className="map-muted">No key risks listed.</p>
          )
        ) : (
          <ul className="map-risk-tags">
            {keyRisks.map((r, i) => (
              <li key={i} className="map-risk-tag">
                <MapMarkdown content={r} className="map-md map-md--risk" compact />
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* 6. Actions */}
      <section className="map-section">
        <div className="map-actions">
          <button type="button" className="map-run" onClick={goToConfig}>
            Run new analysis
          </button>
          <button
            type="button"
            className="map-run"
            disabled={!decision}
            onClick={() => {
              if (!decisionBlob) return;
              const blob = new Blob([decisionBlob], { type: "application/json;charset=utf-8" });
              const url = URL.createObjectURL(blob);
              const a = document.createElement("a");
              a.href = url;
              a.download = `${resultTicker || "analysis"}-decision.json`;
              a.click();
              URL.revokeObjectURL(url);
            }}
          >
            Export JSON
          </button>
        </div>
      </section>
    </div>
  );
}
