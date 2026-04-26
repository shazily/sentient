import {
  FormEvent,
  KeyboardEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { Link } from "react-router-dom";
import useSWR from "swr";
import { MarketAnalysisPanel } from "../components/MarketAnalysisPanel";
import { apiDelete, apiGet, apiGetNoCache, apiPatch, apiPost, apiPostWithStatus, canPerformConnectorMutation } from "../api";

type Session = { id: string; title: string; updated_at?: string };
type ConnectorRow = {
  id: string;
  name: string;
  connector_type: string;
  endpoint?: string;
  enabled?: boolean;
  last_poll_status?: string | null;
  last_poll_message?: string | null;
  /** Rows in DB for this connector (ingested corpus). */
  signal_count?: number;
};
type Keyword = { id: string; term: string };
type PreviewItem = {
  title: string;
  body: string;
  url?: string | null;
  matched_keywords: string[];
  matches_keywords: boolean;
};
type FetchPreview = {
  ok: boolean;
  error?: string;
  keyword_terms: string[];
  fetched_total: number;
  matched_count: number;
  no_match_count: number;
  keyword_match_counts?: Record<string, number>;
  items: PreviewItem[];
};
type RetrievalHit = {
  signal_id: string;
  connector_id: string;
  connector_name: string;
  title: string;
  url?: string | null;
  /** Lexical overlap with the user question (from API or recomputed on reload). */
  query_overlap?: number;
  vector_score?: number | null;
  /** Connector keyword hits stored at ingest (preview gate). */
  matched_keywords?: string[];
  /** How many question terms hit those ingest tags (whole-word). */
  ingest_tag_overlap?: number;
};
type ChatMessage = {
  role: "user" | "assistant";
  content: string;
  signal_ids_used?: string[];
  retrieval?: RetrievalHit[];
};

const _QUERY_STOP_CLIENT = new Set(
  `
  the and for you are was has have had from with that this your what when where which who
  how why can could would should will may might about into just than then there here some any
  all each other more most use let its our out also not but using based give summary summarize
  briefly cite citations please tell describe list show only just summarise summarize
  today yesterday tomorrow now latest news story stories week month year time new update updates
  talking talks talk said says say report reports according sources source
  pull pulls push pushes run runs make makes get gets see data
  match matches matched keyword keywords interests interest
  my me we key headline headlines day days seven six five four three two eight nine
  selected select highlights digest roundup overview across versus prior
  substantive strongest visible retrieved articles article ingested ingests
  whole word words token tokens parsed parse comparing compare overlap
  important importantly development developments roughly past
  sentence sentences paragraph paragraphs bullet bullets
  they them their theirs matter matters implies imply
  one
  `
    .trim()
    .split(/\s+/),
);

const _QUERY_SHORT_OK = new Set(["us", "uk", "eu", "un", "ai", "dc", "im", "hr"]);

/** Mirrors backend _user_question_for_retrieval — keeps lexical match aligned with retrieval. */
const RETRIEVAL_BOILERPLATE_PREFIXES_CLIENT = [
  "from my corpus only:",
  "from my corpus only",
  "using only the sources below:",
  "using only the numbered sources:",
  "using only the sources provided:",
  "answer using only the sources",
  "strictly from ingested sources",
] as const;

function stripUserQuestionForMatching(q: string): string {
  let s = (q || "").trim();
  if (!s) return "";
  let low = s.toLowerCase();
  for (const p of RETRIEVAL_BOILERPLATE_PREFIXES_CLIENT) {
    if (low.startsWith(p)) {
      s = s.slice(p.length).replace(/^[:\s;\n\t]+/, "").trim();
      low = s.toLowerCase();
    }
  }
  const line = (s.split("\n", 1)[0] || "").trim();
  if (line.length > 240) {
    const cut = line.slice(0, 240);
    const dot = cut.lastIndexOf(". ");
    return (dot > 30 ? cut.slice(0, dot + 1) : cut).trim() || s.slice(0, 320).trim();
  }
  return line || s.slice(0, 320).trim();
}

function significantQueryTokensClient(q: string): string[] {
  const focus = stripUserQuestionForMatching(q);
  const raw = (focus.toLowerCase().match(/[a-z][a-z0-9-]{1,}/g) || []) as string[];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const t of raw) {
    if (t.length < 2 || _QUERY_STOP_CLIENT.has(t)) continue;
    if (t.length === 2 && !_QUERY_SHORT_OK.has(t)) continue;
    if (t.length < 3 && !_QUERY_SHORT_OK.has(t)) continue;
    if (seen.has(t)) continue;
    seen.add(t);
    out.push(t);
  }
  return out.slice(0, 20);
}

function tokenMatchesInBlob(bl: string, t: string): boolean {
  const tok = t.trim().toLowerCase();
  if (!tok) return false;
  const re = new RegExp(`(?<![a-z0-9])${tok.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![a-z0-9])`, "i");
  return re.test(bl);
}

function countQueryOverlapInText(question: string, title: string, body?: string): number {
  const tokens = significantQueryTokensClient(question);
  if (!tokens.length) return 0;
  const bl = `${title} ${body || ""}`.toLowerCase();
  let n = 0;
  for (const t of tokens) {
    if (tokenMatchesInBlob(bl, t)) n += 1;
  }
  return n;
}

function queryLexicalOverlapForHit(hit: RetrievalHit, questionFull: string): number {
  if (typeof hit.query_overlap === "number") return hit.query_overlap;
  return countQueryOverlapInText(questionFull, hit.title || "", "");
}

function parseMatchedKeywordsField(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map(String).map((s) => s.trim()).filter(Boolean);
  if (typeof raw === "string" && raw.trim()) {
    try {
      const p = JSON.parse(raw) as unknown;
      return Array.isArray(p) ? p.map(String).map((s) => s.trim()).filter(Boolean) : [];
    } catch {
      return [];
    }
  }
  return [];
}

function ingestTagOverlapTokens(question: string, tags: string[]): number {
  const tokens = significantQueryTokensClient(question);
  if (!tokens.length || !tags.length) return 0;
  const blob = tags.map((x) => x.toLowerCase()).join(" ");
  let n = 0;
  for (const t of tokens) {
    if (tokenMatchesInBlob(blob, t)) n += 1;
  }
  return n;
}

/** Composite retrieval strength (question ↔ text, question ↔ ingest tags, vector rank). Not editorial judgment. */
function compositeRelevanceTier(
  hit: RetrievalHit,
  questionFull: string,
  questionTokenCount: number,
): "hi" | "md" | "lo" {
  const qFull = questionFull.trim();
  const q = queryLexicalOverlapForHit(hit, questionFull);
  const t = typeof hit.ingest_tag_overlap === "number" ? hit.ingest_tag_overlap : 0;
  const vs = hit.vector_score;
  const denom = Math.max(questionTokenCount, 1);
  const qRatio = denom > 0 ? q / denom : 0;

  if (!qFull) {
    if ((hit.matched_keywords?.length ?? 0) > 0) return "md";
    return "lo";
  }

  if (t >= 1 && q >= 2) return "hi";
  if (q >= 3) return "hi";
  if (t >= 2) return "hi";
  if (q >= 2 && qRatio >= 0.5) return "hi";

  if (t >= 1 && q >= 1) return "md";
  if (q >= 2) return "md";
  if (t >= 1) return "md";
  if (q >= 1 && typeof vs === "number" && !Number.isNaN(vs) && vs >= 0.42) return "md";
  if (qRatio >= 0.25 && q >= 1) return "md";

  return "lo";
}

function tierBadgeLabel(tier: "hi" | "md" | "lo"): string {
  if (tier === "hi") return "HIGH";
  if (tier === "md") return "MED";
  return "LOW";
}

/** Which significant question tokens hit title+body (whole-word). */
function questionTermsMatchedInText(question: string, title: string, body?: string): string[] {
  const tokens = significantQueryTokensClient(question);
  if (!tokens.length) return [];
  const bl = `${title} ${body || ""}`.toLowerCase();
  return tokens.filter((t) => tokenMatchesInBlob(bl, t));
}

function questionTermsUnmatchedInText(question: string, title: string, body?: string): string[] {
  const tokens = significantQueryTokensClient(question);
  const hit = new Set(questionTermsMatchedInText(question, title, body));
  return tokens.filter((t) => !hit.has(t));
}

/** Ingest tags that share at least one whole-word hit with the parsed question. */
function ingestTagsHitByQuestion(question: string, tags: string[]): string[] {
  const tokens = significantQueryTokensClient(question);
  if (!tokens.length || !tags.length) return [];
  const out: string[] = [];
  for (const raw of tags) {
    const tag = String(raw).trim();
    if (!tag) continue;
    const tl = tag.toLowerCase();
    if (tokens.some((tok) => tokenMatchesInBlob(tl, tok))) out.push(tag);
  }
  return out;
}

type ContextTrailState = { citeNumber: number; hit: RetrievalHit; question: string };

function downloadTextFile(filename: string, text: string, mime: string) {
  const blob = new Blob([text], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function retrievalToCsv(rows: RetrievalHit[]): string {
  const esc = (s: string) => `"${String(s).replace(/"/g, '""')}"`;
  const header = ["index", "signal_id", "connector_id", "connector_name", "title", "url"];
  const lines = [header.join(",")];
  rows.forEach((h, i) => {
    lines.push(
      [String(i + 1), h.signal_id, h.connector_id, h.connector_name || "", h.title || "", h.url || ""]
        .map(esc)
        .join(","),
    );
  });
  return lines.join("\n");
}

function formatReportMeta(retrieval: RetrievalHit[]): string {
  const n = retrieval.length;
  const names = [...new Set(retrieval.map((h) => (h.connector_name || "Source").trim()).filter(Boolean))];
  if (n === 0) return "No signals attached";
  return `${n} signal${n === 1 ? "" : "s"} · ${names.join(" · ")}`;
}

function parseSignalIdsFromApi(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map(String).filter(Boolean);
  if (typeof raw === "string" && raw.trim()) {
    try {
      const p = JSON.parse(raw) as unknown;
      return Array.isArray(p) ? p.map(String).filter(Boolean) : [];
    } catch {
      return [];
    }
  }
  return [];
}

function sessionRowToChatMessage(row: Record<string, unknown>): ChatMessage {
  const role = row.role === "assistant" || row.role === "user" ? row.role : "user";
  return {
    role,
    content: typeof row.content === "string" ? row.content : String(row.content ?? ""),
    signal_ids_used: parseSignalIdsFromApi(row.signal_ids_used),
    retrieval: undefined,
  };
}

async function fetchRetrievalHitsForIds(
  ids: string[],
  nameById: Record<string, string>,
): Promise<RetrievalHit[]> {
  const retrieval: RetrievalHit[] = [];
  for (const id of ids.slice(0, 12)) {
    try {
      const sig = await apiGet<{
        id: string;
        connector_id: string;
        title?: string;
        url?: string | null;
        matched_keywords?: unknown;
      }>(`/api/signals/${encodeURIComponent(id)}`);
      const mk = parseMatchedKeywordsField(sig.matched_keywords);
      retrieval.push({
        signal_id: sig.id,
        connector_id: sig.connector_id,
        connector_name: (nameById[sig.connector_id] || "").trim() || "Source",
        title: (sig.title && sig.title.trim()) || "Untitled",
        url: sig.url ?? null,
        matched_keywords: mk,
      });
    } catch {
      retrieval.push({
        signal_id: id,
        connector_id: "",
        connector_name: "",
        title: "Could not load this signal",
        url: null,
      });
    }
  }
  return retrieval;
}

type AnalystStarterPick = { title: string; sub: string; prompt: string };
type AnalystStarterCategory = { id: string; label: string; items: AnalystStarterPick[] };

/** Short example prompts (two per theme). `prompt` is what we send — plain analyst ask, no template boilerplate. */
const ANALYST_STARTER_CATEGORIES: AnalystStarterCategory[] = [
  {
    id: "pulse",
    label: "Pulse",
    items: [
      {
        title: "Week in headlines",
        sub: "Last 7 days",
        prompt:
          "Summarize the most important developments in the retrieved articles from roughly the past week, with one sentence each on why they matter.",
      },
      {
        title: "48-hour shift",
        sub: "What changed",
        prompt:
          "Contrast what looks new in roughly the last 48 hours versus the prior week in the retrieved articles — only cite what the text supports.",
      },
    ],
  },
  {
    id: "macro",
    label: "Macro",
    items: [
      {
        title: "Rates & inflation",
        sub: "What sources actually say",
        prompt: "Do my selected sources discuss interest rates, inflation, or growth expectations? If they do not, say so clearly.",
      },
      {
        title: "FX & commodities",
        sub: "Drivers in corpus",
        prompt: "What FX or commodity drivers appear in my selected sources? If nothing relevant, say so.",
      },
    ],
  },
  {
    id: "geo",
    label: "Geopolitics",
    items: [
      {
        title: "Escalation scan",
        sub: "Sanctions, security",
        prompt: "Escalation or de-escalation signals (sanctions, military, diplomacy) in my selected sources.",
      },
      {
        title: "Supply chokepoints",
        sub: "Logistics risk",
        prompt: "Supply-chain or logistics chokepoints mentioned in my selected sources; note implications briefly.",
      },
    ],
  },
  {
    id: "policy",
    label: "Policy",
    items: [
      {
        title: "Implementation",
        sub: "Deadlines",
        prompt: "Regulatory implementation timelines or guidance in my selected sources.",
      },
      {
        title: "Enforcement",
        sub: "Probes & fines",
        prompt: "Enforcement, probes, or fines mentioned in my selected sources; separate fact from allegation where needed.",
      },
    ],
  },
  {
    id: "sector",
    label: "Sectors",
    items: [
      {
        title: "Energy",
        sub: "Transition & price",
        prompt: "Energy transition or pricing themes in my selected sources; note if items are mostly marketing fluff.",
      },
      {
        title: "Tech supply",
        sub: "Capacity & risk",
        prompt: "Tech supply chain risks or capacity signals in my selected sources.",
      },
    ],
  },
  {
    id: "intel",
    label: "Intel",
    items: [
      {
        title: "Triangulate",
        sub: "Corroboration",
        prompt: "Triangulate the strongest claim from the latest answer across the sources you used; flag if it is single-source.",
      },
      {
        title: "Blind spots",
        sub: "Missing angles",
        prompt: "What angles does my question imply that these sources do not cover? Gaps only — do not invent stories.",
      },
    ],
  },
];

function AnalystPromptPickPanel(props: {
  disabled: boolean;
  onPick: (prompt: string) => void;
  onAfterPick?: () => void;
  className?: string;
}) {
  const { disabled, onPick, onAfterPick, className } = props;
  const [tab, setTab] = useState(ANALYST_STARTER_CATEGORIES[0]?.id ?? "pulse");
  const active = ANALYST_STARTER_CATEGORIES.find((c) => c.id === tab) ?? ANALYST_STARTER_CATEGORIES[0];

  return (
    <div className={`rp-prompt-pick-panel${className ? ` ${className}` : ""}`}>
      <div className="rp-starter-tabs" role="tablist" aria-label="Example prompt topics">
        {ANALYST_STARTER_CATEGORIES.map((cat) => (
          <button
            key={cat.id}
            type="button"
            role="tab"
            aria-selected={tab === cat.id}
            className={`rp-starter-tab${tab === cat.id ? " rp-starter-tab--on" : ""}`}
            disabled={disabled}
            onClick={() => setTab(cat.id)}
          >
            {cat.label}
          </button>
        ))}
      </div>
      <div className="rp-starter-hero-grid" role="tabpanel" aria-label={active?.label}>
        {(active?.items ?? []).map((it) => (
          <button
            key={`${tab}-${it.title}`}
            type="button"
            className="rp-starter-card"
            disabled={disabled}
            onClick={() => {
              onPick(it.prompt);
              onAfterPick?.();
            }}
          >
            <strong>{it.title}</strong>
            <span>{it.sub}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

function typeIconClass(t: string): string {
  if (t === "rss") return "ic-rss";
  if (t === "scraper") return "ic-web";
  if (t === "market_analysis") return "ic-mkt";
  return "ic-api";
}

function typeLabel(t: string): string {
  if (t === "rss") return "RSS";
  if (t === "scraper") return "WEB";
  if (t === "open_data" || t === "rest_api") return "API";
  if (t === "market_analysis") return "MKT";
  return t.slice(0, 3).toUpperCase();
}

const LS_RAIL_W = "sentient-rp-left-w";
const LS_RAIL_COLLAPSED = "sentient-rp-left-collapsed";
const LS_FEEDS_OPEN = "sentient-rp-feeds-open";
const LS_RESEARCH_ANON = "sentient_research_anon_id";
/** Session-scoped Topic Rules filters (not connector ingest keywords). */
const LS_RESEARCH_TOPIC_FILTERS = "sentient-research-topic-filters";

function readResearchTopicTerms(): string[] {
  try {
    const raw = localStorage.getItem(LS_RESEARCH_TOPIC_FILTERS);
    if (!raw) return [];
    const p = JSON.parse(raw) as unknown;
    if (!Array.isArray(p)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const x of p) {
      const t = String(x ?? "").trim();
      if (t.length < 2) continue;
      const k = t.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(t);
    }
    return out.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
  } catch {
    return [];
  }
}

function ensureResearchAnonId(): void {
  try {
    if (localStorage.getItem("sentient_access_token")?.trim()) return;
    if (!localStorage.getItem(LS_RESEARCH_ANON)?.trim()) {
      localStorage.setItem(LS_RESEARCH_ANON, crypto.randomUUID());
    }
  } catch {
    /* ignore */
  }
}

function clampRailWidth(n: number): number {
  return Math.max(220, Math.min(560, Math.round(n)));
}

export function Research() {
  const {
    data: connectors,
    error: connectorsError,
    isLoading: connectorsLoading,
    mutate: refreshConnectors,
  } = useSWR<ConnectorRow[]>("/api/connectors", apiGet);
  const { data: healthInfo } = useSWR<{
    admin_auth_required?: boolean;
    user_auth_enabled?: boolean;
    access_requests_enabled?: boolean;
    active_provider?: string | null;
    active_model?: string | null;
    alpha_vantage_configured?: boolean;
  }>("/api/health", apiGet, { refreshInterval: 60_000 });
  const hasUserAccess = Boolean(localStorage.getItem("sentient_access_token")?.trim());
  const { data: meData, mutate: mutateMe } = useSWR<{
    authenticated?: boolean;
    user?: {
      subscription_tier?: string;
      premium_active?: boolean;
      is_admin?: boolean;
      preferred_chat_model?: string | null;
    } | null;
  }>(hasUserAccess && healthInfo?.user_auth_enabled ? "/api/auth/me" : null, apiGet, { refreshInterval: 120_000 });
  const isPremiumTier = Boolean(meData?.authenticated) && Boolean(meData?.user?.premium_active);
  const isAdminUser = Boolean(meData?.authenticated) && Boolean(meData?.user?.is_admin);
  const isFreeTierUser = Boolean(meData?.authenticated) && !isPremiumTier && !isAdminUser;
  const canExportSession = !healthInfo?.user_auth_enabled || isPremiumTier || isAdminUser;
  const { data: composerModels, error: composerModelsError, mutate: mutateComposerModels } = useSWR<{
    models: string[];
    default_model: string | null;
    preferred: string | null;
  }>(isPremiumTier && hasUserAccess ? "/api/auth/composer-models" : null, apiGet, { refreshInterval: 120_000 });
  const { data: chatSessionsList, mutate: refreshChatSessions } = useSWR<Session[]>("/api/chat/sessions", apiGet, {
    revalidateOnFocus: false,
  });

  /** Single backend chat thread; not shown in UI — API requires a session id per message. */
  const [chatSessionId, setChatSessionId] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [keywordsByConn, setKeywordsByConn] = useState<Record<string, Keyword[]>>({});
  const [previewByConn, setPreviewByConn] = useState<Record<string, FetchPreview | null>>({});
  const [previewLoading, setPreviewLoading] = useState<Record<string, boolean>>({});
  const [previewFreshAtByConn, setPreviewFreshAtByConn] = useState<Record<string, number>>({});
  const [freshnessNowMs, setFreshnessNowMs] = useState(() => Date.now());
  const [kwDraft, setKwDraft] = useState<Record<string, string>>({});
  const [pollingId, setPollingId] = useState<string | null>(null);
  const [pollNotice, setPollNotice] = useState<string | null>(null);
  const [marketPanelOpen, setMarketPanelOpen] = useState(false);
  const [marketPanelTicker, setMarketPanelTicker] = useState("");
  const [input, setInput] = useState("");
  const [composerModelBusy, setComposerModelBusy] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [sessionMessagesLoading, setSessionMessagesLoading] = useState(false);
  /** Preview rows checked to bias retrieval toward those articles (if already ingested as Signals). */
  const [pinnedArticles, setPinnedArticles] = useState<
    { connector_id: string; url: string | null; title: string }[]
  >([]);
  /** Preview rows user turned off after they matched keywords (so they stay unchecked). */
  const [autoPinSuppressed, setAutoPinSuppressed] = useState<Set<string>>(() => new Set());
  const [bulkTopicDraft, setBulkTopicDraft] = useState("");
  /** One-line confirmation after bulk-add (no duplicate chip list). */
  const [bulkApplyToast, setBulkApplyToast] = useState<string | null>(null);
  /** Topic Rules filters: drive previews on the Topics tab + chat retrieval (not per-feed ingest tags). */
  const [researchTopicTerms, setResearchTopicTerms] = useState<string[]>(() => readResearchTopicTerms());
  /** Which assistant bubble’s retrieval the right panel shows; null = latest assistant. */
  const [contextReplyIndex, setContextReplyIndex] = useState<number | null>(null);
  const [rightTab, setRightTab] = useState<"context" | "history" | "export">("context");
  const [exportCopiedKind, setExportCopiedKind] = useState<null | "json" | "csv" | "md">(null);
  const [awaitingAssistant, setAwaitingAssistant] = useState(false);
  const [lastSendError, setLastSendError] = useState<string | null>(null);
  /** Session → Context: whole signal list expanded */
  const [sessionContextListOpen, setSessionContextListOpen] = useState(true);
  /** Per-source blocks in Context; key omitted = expanded */
  const [ctxSourceFolded, setCtxSourceFolded] = useState<Record<string, boolean>>({});
  const [feedsSectionOpen, setFeedsSectionOpen] = useState(true);
  const [leftRailTab, setLeftRailTab] = useState<"topics" | "sources">("topics");
  const [leftRailCollapsed, setLeftRailCollapsed] = useState(false);
  const [leftRailWidth, setLeftRailWidth] = useState(280);
  const previewSeqByConnRef = useRef<Record<string, number>>({});
  const canMutate = canPerformConnectorMutation(healthInfo);
  const canManageSources = !healthInfo?.user_auth_enabled || isPremiumTier || isAdminUser;
  const addSourcesHref = useMemo(() => {
    const next = encodeURIComponent("/setup?tab=connectors");
    if (healthInfo?.user_auth_enabled && !canManageSources) {
      return `/login?next=${next}`;
    }
    return "/setup?tab=connectors";
  }, [healthInfo?.user_auth_enabled, canManageSources]);

  const sortedComposerModels = useMemo(() => {
    const raw = composerModels?.models;
    const pref = (composerModels?.preferred || "").trim();
    const base = Array.isArray(raw) ? [...new Set(raw.map((x) => String(x)))] : [];
    if (pref && !base.includes(pref)) {
      base.push(pref);
    }
    return base.sort((a, b) => a.localeCompare(b));
  }, [composerModels?.models, composerModels?.preferred]);

  const showComposerPicker =
    isPremiumTier && hasUserAccess && !composerModelsError && sortedComposerModels.length > 0;

  const displayChatModel = useMemo(() => {
    const pref = (composerModels?.preferred || "").trim();
    if (pref) {
      return pref;
    }
    const inst = (healthInfo?.active_model || "").trim();
    if (inst) {
      return inst;
    }
    return "No model";
  }, [composerModels?.preferred, healthInfo?.active_model]);

  const onComposerModelChange = useCallback(
    async (e: ChangeEvent<HTMLSelectElement>) => {
      const v = e.target.value;
      setComposerModelBusy(true);
      try {
        await apiPatch<{ ok?: boolean }>("/api/auth/me/composer-model", { model: v === "" ? null : v });
        await mutateComposerModels();
        await mutateMe();
      } finally {
        setComposerModelBusy(false);
      }
    },
    [mutateComposerModels, mutateMe],
  );

  const [contextTrail, setContextTrail] = useState<ContextTrailState | null>(null);
  /** Citation [n] clicked in the answer — pulse the matching Context card. */
  const [focusedCite, setFocusedCite] = useState<number | null>(null);
  const contextTrailDlgRef = useRef<HTMLDialogElement>(null);
  const [analystLibOpen, setAnalystLibOpen] = useState(false);
  const analystLibDlgRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const el = contextTrailDlgRef.current;
    if (!el) return;
    if (contextTrail) {
      if (!el.open) el.showModal();
    } else if (el.open) {
      el.close();
    }
  }, [contextTrail]);

  useEffect(() => {
    const el = analystLibDlgRef.current;
    if (!el) return;
    if (analystLibOpen) {
      if (!el.open) el.showModal();
    } else if (el.open) {
      el.close();
    }
  }, [analystLibOpen]);

  useEffect(() => {
    if (focusedCite === null) return;
    const t = window.setTimeout(() => setFocusedCite(null), 4000);
    return () => window.clearTimeout(t);
  }, [focusedCite]);

  useLayoutEffect(() => {
    ensureResearchAnonId();
  }, []);

  useEffect(() => {
    try {
      const w = Number(localStorage.getItem(LS_RAIL_W));
      if (!Number.isNaN(w)) setLeftRailWidth(clampRailWidth(w));
      if (localStorage.getItem(LS_RAIL_COLLAPSED) === "1") setLeftRailCollapsed(true);
      if (localStorage.getItem(LS_FEEDS_OPEN) === "0") setFeedsSectionOpen(false);
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(LS_RAIL_W, String(leftRailWidth));
    } catch {
      /* ignore */
    }
  }, [leftRailWidth]);

  useEffect(() => {
    try {
      localStorage.setItem(LS_RAIL_COLLAPSED, leftRailCollapsed ? "1" : "0");
    } catch {
      /* ignore */
    }
  }, [leftRailCollapsed]);

  useEffect(() => {
    try {
      localStorage.setItem(LS_FEEDS_OPEN, feedsSectionOpen ? "1" : "0");
    } catch {
      /* ignore */
    }
  }, [feedsSectionOpen]);

  function onLeftResizePointerDown(e: ReactMouseEvent<HTMLDivElement>) {
    e.preventDefault();
    const startX = e.clientX;
    const startW = leftRailWidth;
    function move(me: globalThis.MouseEvent) {
      setLeftRailWidth(clampRailWidth(startW + me.clientX - startX));
    }
    function up() {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    }
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  }

  function onLeftResizeKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      setLeftRailWidth((w) => clampRailWidth(w - 24));
    }
    if (e.key === "ArrowRight") {
      e.preventDefault();
      setLeftRailWidth((w) => clampRailWidth(w + 24));
    }
  }

  /** Fresh thread on every visit / full page reload; reopen older threads from History → Past sessions. */
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const title = `Research · ${new Date().toLocaleString(undefined, {
          month: "short",
          day: "numeric",
          hour: "2-digit",
          minute: "2-digit",
        })}`;
        const created = await apiPost<Session>("/api/chat/sessions", { title });
        if (cancelled) return;
        setChatSessionId(created.id);
        void refreshChatSessions();
      } catch {
        /* optional when API down */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  /** Reload thread from API and hydrate assistant rows so Context matches DB after refresh. */
  useEffect(() => {
    if (!chatSessionId) return;
    let cancelled = false;
    setSessionMessagesLoading(true);
    void (async () => {
      try {
        const data = await apiGet<{ messages?: Record<string, unknown>[]; error?: string }>(
          `/api/chat/sessions/${chatSessionId}`,
        );
        if (cancelled) return;
        if (!data || typeof data !== "object" || data.error || !Array.isArray(data.messages)) {
          setMessages([]);
          return;
        }
        const mapped = data.messages.map((r) => sessionRowToChatMessage(r));
        const connectors = await apiGet<ConnectorRow[]>("/api/connectors").catch(() => []);
        const nameById: Record<string, string> = Object.fromEntries((connectors || []).map((c) => [c.id, c.name]));

        const hydrated: ChatMessage[] = [];
        for (let mi = 0; mi < mapped.length; mi += 1) {
          const m = mapped[mi];
          if (m.role !== "assistant" || (m.retrieval?.length ?? 0) > 0) {
            hydrated.push(m);
            continue;
          }
          const ids = (m.signal_ids_used || []).slice(0, 12);
          if (!ids.length) {
            hydrated.push(m);
            continue;
          }
          const prevUser = mi > 0 && mapped[mi - 1]?.role === "user" ? String(mapped[mi - 1].content || "") : "";
          let retrieval = await fetchRetrievalHitsForIds(ids, nameById);
          if (prevUser) {
            retrieval = retrieval.map((h) => ({
              ...h,
              query_overlap: countQueryOverlapInText(prevUser, h.title || "", ""),
              ingest_tag_overlap: ingestTagOverlapTokens(prevUser, h.matched_keywords || []),
            }));
          }
          hydrated.push({ ...m, retrieval });
        }
        if (!cancelled) setMessages(hydrated);
      } catch {
        if (!cancelled) setMessages([]);
      } finally {
        if (!cancelled) setSessionMessagesLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [chatSessionId]);

  useEffect(() => {
    const list = connectors || [];
    setSelectedIds((prev) => {
      if (prev.length === 0 && sourceList.length) return sourceList.map((c) => c.id);
      return prev.filter((id) => list.some((c) => c.id === id));
    });
  }, [connectors]);

  const connectorIdsKey = useMemo(() => (connectors || []).map((c) => c.id).sort().join(","), [connectors]);
  const selectedIdsKey = useMemo(() => [...selectedIds].sort().join(","), [selectedIds]);

  useEffect(() => {
    try {
      localStorage.setItem(LS_RESEARCH_TOPIC_FILTERS, JSON.stringify(researchTopicTerms));
    } catch {
      /* ignore */
    }
  }, [researchTopicTerms]);

  const hasUserMessaged = useMemo(() => messages.some((m) => m.role === "user"), [messages]);

  const latestAssistantIdx = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i].role === "assistant") return i;
    }
    return null as number | null;
  }, [messages]);

  const selectedAssistantForContext = useMemo(() => {
    if (contextReplyIndex !== null) {
      const m = messages[contextReplyIndex];
      if (m?.role === "assistant") return contextReplyIndex;
    }
    return latestAssistantIdx;
  }, [messages, contextReplyIndex, latestAssistantIdx]);

  const displayedRetrieval = useMemo(() => {
    if (selectedAssistantForContext === null) return [] as RetrievalHit[];
    const m = messages[selectedAssistantForContext];
    return m?.retrieval?.length ? m.retrieval : ([] as RetrievalHit[]);
  }, [messages, selectedAssistantForContext]);

  const assistantForContextEmpty = useMemo(() => {
    if (selectedAssistantForContext === null) return null as ChatMessage | null;
    return messages[selectedAssistantForContext] ?? null;
  }, [messages, selectedAssistantForContext]);

  const contextHistoryEntries = useMemo(() => {
    const out: { assistantIdx: number; userPreview: string; signalCount: number; turnIndex: number }[] = [];
    let turnIndex = 0;
    for (let i = 0; i < messages.length; i += 1) {
      if (messages[i].role !== "assistant") continue;
      turnIndex += 1;
      const prev = messages[i - 1];
      const raw = prev?.role === "user" ? prev.content : "";
      const one = raw.replace(/\s+/g, " ").trim();
      const userPreview =
        one.length > 52 ? `${one.slice(0, 52)}…` : one || "—";
      out.push({
        assistantIdx: i,
        userPreview,
        signalCount: messages[i].retrieval?.length ?? 0,
        turnIndex,
      });
    }
    return out;
  }, [messages]);

  const contextQuestionPreview = useMemo(() => {
    if (selectedAssistantForContext === null) return "";
    return (
      contextHistoryEntries.find((e) => e.assistantIdx === selectedAssistantForContext)?.userPreview ?? ""
    );
  }, [selectedAssistantForContext, contextHistoryEntries]);

  const userContentForContextTurn = useMemo(() => {
    if (selectedAssistantForContext === null) return "";
    const i = selectedAssistantForContext;
    const prev = messages[i - 1];
    return prev?.role === "user" ? prev.content : "";
  }, [messages, selectedAssistantForContext]);

  /** First-line / boilerplate-stripped question — matches backend lexical retrieval. */
  const userQuestionLexical = useMemo(
    () => stripUserQuestionForMatching(userContentForContextTurn),
    [userContentForContextTurn],
  );

  useEffect(() => {
    setSessionContextListOpen(true);
    setCtxSourceFolded({});
    setFocusedCite(null);
  }, [selectedAssistantForContext]);

  function contextHistoryRowActive(assistantIdx: number): boolean {
    if (contextReplyIndex !== null) return contextReplyIndex === assistantIdx;
    return latestAssistantIdx === assistantIdx;
  }

  const lineageExportPayload = useMemo(
    () => ({
      session_id: chatSessionId,
      assistant_index: selectedAssistantForContext,
      question_preview: contextQuestionPreview,
      signal_ids_used: assistantForContextEmpty?.signal_ids_used ?? [],
      retrieval: displayedRetrieval,
    }),
    [
      chatSessionId,
      selectedAssistantForContext,
      contextQuestionPreview,
      assistantForContextEmpty?.signal_ids_used,
      displayedRetrieval,
    ],
  );

  async function copyLineageJson() {
    try {
      await navigator.clipboard.writeText(JSON.stringify(lineageExportPayload, null, 2));
      setExportCopiedKind("json");
      window.setTimeout(() => setExportCopiedKind(null), 2000);
    } catch {
      setExportCopiedKind(null);
    }
  }

  function downloadSignalsCsv() {
    if (!displayedRetrieval.length) return;
    downloadTextFile(
      `sentient-signals-${selectedAssistantForContext ?? "export"}.csv`,
      retrievalToCsv(displayedRetrieval),
      "text/csv",
    );
  }

  function downloadMarkdownReport() {
    const q = contextQuestionPreview || "—";
    const body = assistantForContextEmpty?.content ?? "";
    const lines = displayedRetrieval.map(
      (h, i) => `- [${i + 1}] **${(h.title || "").replace(/\n/g, " ")}** — ${h.connector_name || "Source"}`,
    );
    const md = `# SENTIENT report\n\n## Question\n${q}\n\n## Answer\n${body}\n\n## Signals used\n${lines.join("\n") || "_None_"}\n`;
    downloadTextFile(
      `sentient-report-${selectedAssistantForContext ?? "export"}.md`,
      md,
      "text/markdown",
    );
  }

  const questionTokenCount = useMemo(
    () => significantQueryTokensClient(userContentForContextTurn).length,
    [userContentForContextTurn],
  );

  /** Every connector in chat scope, with this turn’s hits (may be empty per source). */
  const contextSourcesLayout = useMemo(() => {
    const list = connectors || [];
    const selected = list.filter((c) => selectedIds.includes(c.id));
    const byId = new Map<string, { hit: RetrievalHit; citeIdx: number }[]>();
    displayedRetrieval.forEach((h, idx) => {
      const cid = (h.connector_id || "").trim();
      if (!cid) return;
      if (!byId.has(cid)) byId.set(cid, []);
      byId.get(cid)!.push({ hit: h, citeIdx: idx });
    });
    return selected.map((c) => ({
      connectorId: c.id,
      name: c.name,
      connectorType: c.connector_type,
      rows: byId.get(c.id) || [],
    }));
  }, [connectors, selectedIds, displayedRetrieval]);

  const loadConnectorExtras = useCallback(
    async (cid: string, profile: "topics" | "sources") => {
      const seq = (previewSeqByConnRef.current[cid] || 0) + 1;
      previewSeqByConnRef.current[cid] = seq;
      try {
        const kws = await apiGet<Keyword[]>(`/api/connectors/${cid}/keywords`);
        if (previewSeqByConnRef.current[cid] !== seq) return;
        setKeywordsByConn((p) => ({ ...p, [cid]: Array.isArray(kws) ? kws : [] }));
      } catch {
        if (previewSeqByConnRef.current[cid] !== seq) return;
        setKeywordsByConn((p) => ({ ...p, [cid]: [] }));
      }

      const params = new URLSearchParams();
      params.set("limit", "80");
      params.set("include_all", "1");
      if (profile === "sources") {
        params.set("raw_fetch", "1");
      } else {
        const hasTerms = researchTopicTerms.some((t) => t.trim().length > 0);
        if (hasTerms) {
          for (const t of researchTopicTerms) {
            const s = t.trim();
            if (s) params.append("match_terms", s);
          }
        } else {
          params.set("raw_fetch", "1");
        }
      }

      setPreviewLoading((p) => ({ ...p, [cid]: true }));
      try {
        const previewRaw = await apiGetNoCache<FetchPreview | { error: string }>(
          `/api/connectors/${cid}/preview?${params.toString()}`,
        );
        if (previewSeqByConnRef.current[cid] !== seq) return;
        const preview: FetchPreview =
          "error" in previewRaw && !("ok" in previewRaw)
            ? {
                ok: false,
                error: previewRaw.error,
                keyword_terms: [],
                fetched_total: 0,
                matched_count: 0,
                no_match_count: 0,
                keyword_match_counts: {},
                items: [],
              }
            : (previewRaw as FetchPreview);
        setPreviewByConn((p) => ({ ...p, [cid]: preview }));
        if (preview.ok) {
          setPreviewFreshAtByConn((p) => ({ ...p, [cid]: Date.now() }));
        }
      } catch (e) {
        if (previewSeqByConnRef.current[cid] !== seq) return;
        const msg = e instanceof Error ? e.message : "Preview request failed";
        setPreviewByConn((p) => ({
          ...p,
          [cid]: {
            ok: false,
            error: msg,
            keyword_terms: [],
            fetched_total: 0,
            matched_count: 0,
            no_match_count: 0,
            keyword_match_counts: {},
            items: [],
          },
        }));
      } finally {
        if (previewSeqByConnRef.current[cid] === seq) {
          setPreviewLoading((p) => ({ ...p, [cid]: false }));
        }
      }
    },
    [researchTopicTerms],
  );

  useEffect(() => {
    Object.keys(expanded).forEach((cid) => {
      if (expanded[cid]) void loadConnectorExtras(cid, "sources");
    });
  }, [expanded, loadConnectorExtras, connectorIdsKey]);

  useEffect(() => {
    if (leftRailTab !== "topics" || !selectedIds.length) return;
    void Promise.all(selectedIds.map((cid) => loadConnectorExtras(cid, "topics")));
  }, [leftRailTab, selectedIdsKey, researchTopicTerms, loadConnectorExtras, selectedIds]);

  useEffect(() => {
    if (leftRailTab !== "sources") return;
    const ids = Object.keys(expanded).filter((cid) => expanded[cid]);
    if (!ids.length) return;
    void Promise.all(ids.map((cid) => loadConnectorExtras(cid, "sources")));
  }, [leftRailTab, expanded, loadConnectorExtras]);

  /** Rolled up from live RSS previews (Topic Rules tab uses session filter terms for matches). */
  const showLiveHeadlineCounts = useMemo(
    () => selectedIds.length > 0 && researchTopicTerms.length > 0,
    [selectedIds.length, researchTopicTerms.length],
  );

  const scopeKeywordMatchSnapshot = useMemo(() => {
    let sourcesWithOkPreview = 0;
    let matchedSum = 0;
    let fetchedSum = 0;
    let previewLoadingCount = 0;
    for (const id of selectedIds) {
      if (previewLoading[id]) previewLoadingCount += 1;
      const pv = previewByConn[id];
      if (!pv?.ok) continue;
      sourcesWithOkPreview += 1;
      matchedSum += pv.matched_count;
      fetchedSum += pv.fetched_total;
    }
    return {
      scopeCount: selectedIds.length,
      sourcesWithOkPreview,
      matchedSum,
      fetchedSum,
      previewLoadingCount,
    };
  }, [selectedIds, previewByConn, previewLoading]);

  useEffect(() => {
    const timer = window.setInterval(() => setFreshnessNowMs(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, []);

  const scopePreviewFreshness = useMemo(() => {
    const staleAfterMs = 2 * 60 * 1000;
    const formatAge = (ms: number) => {
      if (ms < 1000) return "just now";
      const sec = Math.floor(ms / 1000);
      if (sec < 60) return `${sec}s`;
      const min = Math.floor(sec / 60);
      if (min < 60) return `${min}m`;
      const hr = Math.floor(min / 60);
      const remMin = min % 60;
      return remMin > 0 ? `${hr}h ${remMin}m` : `${hr}h`;
    };
    const times = selectedIds
      .map((id) => previewFreshAtByConn[id] || 0)
      .filter((v): v is number => v > 0)
      .sort((a, b) => a - b);
    const loadedCount = times.length;
    const scopeCount = selectedIds.length;
    const missingCount = Math.max(0, scopeCount - loadedCount);
    if (loadedCount === 0) {
      return {
        stale: false,
        status: "No successful preview refresh yet.",
        detail:
          scopeCount > 0 ? `Loaded 0/${scopeCount} feeds. Run Refresh counts to pull live rows.` : "No feeds in scope.",
      };
    }
    const oldestAt = times[0];
    const latestAt = times[times.length - 1];
    const oldestAgeMs = Math.max(0, freshnessNowMs - oldestAt);
    const latestAgeMs = Math.max(0, freshnessNowMs - latestAt);
    const stale = oldestAgeMs > staleAfterMs && scopeKeywordMatchSnapshot.previewLoadingCount === 0;
    return {
      stale,
      status: `Last refreshed ${formatAge(latestAgeMs)} ago (${loadedCount}/${scopeCount} feed${scopeCount === 1 ? "" : "s"}).`,
      detail: stale
        ? `Stale data warning: oldest feed is ${formatAge(oldestAgeMs)} old. Refresh counts to update topic links.`
        : `${missingCount > 0 ? `${missingCount} feed(s) still unloaded. ` : ""}Oldest feed snapshot is ${formatAge(oldestAgeMs)} old.`,
    };
  }, [selectedIds, previewFreshAtByConn, freshnessNowMs, scopeKeywordMatchSnapshot.previewLoadingCount]);

  const scopeMatchedRowsByTopic = useMemo(() => {
    const nameById = new Map((connectors || []).map((c) => [c.id, c.name]));
    const topicIndex = new Map<
      string,
      {
        topic: string;
        sources: { connectorId: string; connectorName: string; rows: PreviewItem[] }[];
      }
    >();
    const sourceIndexByTopic = new Map<string, Map<string, { connectorId: string; connectorName: string; rows: PreviewItem[] }>>();
    const norm = (t: string) => t.trim().toLowerCase();
    for (const topic of researchTopicTerms) {
      const key = norm(topic);
      topicIndex.set(key, { topic, sources: [] });
      sourceIndexByTopic.set(key, new Map());
    }
    for (const cid of selectedIds) {
      const pv = previewByConn[cid];
      if (!pv?.ok) continue;
      for (const item of pv.items || []) {
        if (!item.matches_keywords) continue;
        for (const mk of item.matched_keywords || []) {
          const topicKey = norm(mk);
          const bucket = topicIndex.get(topicKey);
          if (!bucket) continue;
          const bySource = sourceIndexByTopic.get(topicKey);
          if (!bySource) continue;
          if (!bySource.has(cid)) {
            bySource.set(cid, {
              connectorId: cid,
              connectorName: nameById.get(cid) || "Source",
              rows: [],
            });
          }
          bySource.get(cid)!.rows.push(item);
        }
      }
    }
    for (const [topicKey, bucket] of topicIndex) {
      const src = sourceIndexByTopic.get(topicKey);
      bucket.sources = src ? [...src.values()] : [];
    }
    return [...topicIndex.values()];
  }, [connectors, selectedIds, previewByConn, researchTopicTerms]);

  const [scopePreviewRefreshBusy, setScopePreviewRefreshBusy] = useState(false);

  async function refreshPreviewMatchForAllInScope() {
    if (!selectedIds.length) return;
    setScopePreviewRefreshBusy(true);
    try {
      await Promise.all(selectedIds.map((cid) => loadConnectorExtras(cid, "topics")));
    } finally {
      setScopePreviewRefreshBusy(false);
    }
  }

  function toggleExpanded(cid: string) {
    setExpanded((p) => {
      const next = !p[cid];
      return { ...p, [cid]: next };
    });
  }

  function toggleScope(cid: string) {
    setSelectedIds((s) => (s.includes(cid) ? s.filter((id) => id !== cid) : [...s, cid]));
  }

  function samePreviewPin(
    p: { connector_id: string; url: string | null; title: string },
    cid: string,
    item: PreviewItem,
  ): boolean {
    return (
      p.connector_id === cid &&
      p.title.trim() === item.title.trim() &&
      (p.url || "").trim() === (item.url || "").trim()
    );
  }

  function isPinnedArticle(cid: string, item: PreviewItem): boolean {
    return pinnedArticles.some((p) => samePreviewPin(p, cid, item));
  }

  function previewItemKey(cid: string, item: PreviewItem, idx: number): string {
    const u = (item.url || "").trim();
    return u ? `${cid}::${u}` : `${cid}::i${idx}::${item.title.trim()}`;
  }

  function isPreferInNextAnswer(cid: string, item: PreviewItem, idx: number): boolean {
    if (isPinnedArticle(cid, item)) return true;
    if (autoPinSuppressed.has(previewItemKey(cid, item, idx))) return false;
    return item.matches_keywords;
  }

  function togglePreferInNextAnswer(cid: string, item: PreviewItem, idx: number) {
    const k = previewItemKey(cid, item, idx);
    const pinned = isPinnedArticle(cid, item);
    const effectiveOn = pinned || (item.matches_keywords && !autoPinSuppressed.has(k));
    if (effectiveOn) {
      if (pinned) {
        setPinnedArticles((prev) => prev.filter((p) => !samePreviewPin(p, cid, item)));
      }
      if (item.matches_keywords) {
        setAutoPinSuppressed((prev) => new Set(prev).add(k));
      }
      return;
    }
    setAutoPinSuppressed((prev) => {
      const n = new Set(prev);
      n.delete(k);
      return n;
    });
    setPinnedArticles((prev) => {
      if (prev.some((p) => samePreviewPin(p, cid, item))) return prev;
      return [...prev, { connector_id: cid, url: item.url ?? null, title: item.title }];
    });
  }

  const pinsForChatSend = useMemo(() => {
    const rows: { connector_id: string; url: string | null; title: string }[] = [];
    const seen = new Set<string>();
    const add = (cid: string, url: string | null, title: string) => {
      const dedupe = `${cid}\0${(url || "").trim()}\0${title.trim()}`;
      if (seen.has(dedupe)) return;
      seen.add(dedupe);
      rows.push({ connector_id: cid, url, title });
    };
    for (const p of pinnedArticles) {
      if (selectedIds.includes(p.connector_id)) add(p.connector_id, p.url, p.title);
    }
    for (const cid of selectedIds) {
      const pv = previewByConn[cid];
      if (!pv?.ok || !pv.items?.length) continue;
      pv.items.forEach((item, idx) => {
        const k = previewItemKey(cid, item, idx);
        const pinned = pinnedArticles.some((pr) => samePreviewPin(pr, cid, item));
        const on = pinned || (item.matches_keywords && !autoPinSuppressed.has(k));
        if (on) add(cid, item.url ?? null, item.title);
      });
    }
    return rows;
  }, [pinnedArticles, previewByConn, selectedIds, autoPinSuppressed]);

  async function addKeyword(cid: string) {
    if (!canMutate) return;
    const term = (kwDraft[cid] || "").trim();
    if (!term) return;
    await apiPost(`/api/connectors/${cid}/keywords`, { term });
    setKwDraft((p) => ({ ...p, [cid]: "" }));
    await loadConnectorExtras(cid, "sources");
  }

  async function removeKeyword(cid: string, kwId: string) {
    if (!canMutate) return;
    await apiDelete(`/api/connectors/${cid}/keywords/${kwId}`);
    await loadConnectorExtras(cid, "sources");
  }

  function normKeywordTerm(t: string): string {
    return t.trim().toLowerCase();
  }

  /** Remove a Topic Rules filter (session-scoped; does not change ingest tags on feeds). */
  function removeResearchTopic(displayTerm: string) {
    const target = normKeywordTerm(displayTerm);
    if (!target) return;
    setResearchTopicTerms((prev) => prev.filter((t) => normKeywordTerm(t) !== target));
  }

  function addResearchTopicsFromBulk() {
    const terms = bulkTopicDraft
      .split(/[\n,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (!terms.length || selectedIds.length === 0) return;
    setResearchTopicTerms((prev) => {
      const seen = new Set<string>();
      const merged: string[] = [];
      const push = (raw: string) => {
        const t = raw.trim();
        if (t.length < 2) return;
        const k = t.toLowerCase();
        if (seen.has(k)) return;
        seen.add(k);
        merged.push(t);
      };
      for (const t of prev) push(t);
      for (const t of terms) push(t);
      merged.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
      return merged;
    });
    setBulkTopicDraft("");
    setBulkApplyToast(
      `Added ${terms.join(" · ")} to research filters. Ingest tags on each feed stay under Feed Sources.`,
    );
  }

  async function pollConnector(cid: string) {
    if (!canMutate) return;
    setPollingId(cid);
    try {
      const { status, data } = await apiPostWithStatus<Record<string, unknown>>(`/api/connectors/${cid}/poll`);
      if (status === 202) {
        const jid = typeof data.job_id === "string" ? data.job_id : "";
        setPollNotice(jid ? `Poll queued (job ${jid}). When Redis + n8n are configured, ingest runs in the background.` : "Poll queued.");
        window.setTimeout(() => setPollNotice(null), 10_000);
      }
      await refreshConnectors();
      await loadConnectorExtras(cid, "sources");
    } finally {
      setPollingId(null);
    }
  }

  function injectTitle(title: string) {
    setInput(`Tell me more: "${title}"`);
  }

  async function send(e?: FormEvent, override?: string) {
    e?.preventDefault();
    const raw = override ?? input;
    const content = raw.trim();
    if (!content) return;
    if (tryInterceptMarketAnalysis(content)) {
      setInput("");
      return;
    }
    if (!chatSessionId) return;
    setLastSendError(null);
    setContextReplyIndex(null);
    setFocusedCite(null);
    setRightTab("context");
    setInput("");
    setAwaitingAssistant(true);
    setMessages((m) => [...m, { role: "user", content }]);
    try {
      const resp = await apiPost<{
        content: string;
        signal_ids_used: string[];
        retrieval?: RetrievalHit[];
        retrieval_top_k?: number;
      }>(`/api/chat/sessions/${chatSessionId}/messages`, {
        content,
        connector_ids: selectedIds,
        pinned_articles: pinsForChatSend,
        research_topic_terms: researchTopicTerms,
      });
      const ids = resp.signal_ids_used || [];
      let retrieval = resp.retrieval || [];
      if (retrieval.length === 0 && ids.length > 0) {
        const connList = connectors || [];
        const nameById: Record<string, string> = Object.fromEntries(connList.map((c) => [c.id, c.name]));
        retrieval = await fetchRetrievalHitsForIds(ids, nameById);
      }
      setMessages((m) => [
        ...m,
        {
          role: "assistant",
          content: resp.content,
          signal_ids_used: ids,
          retrieval,
        },
      ]);
      void refreshChatSessions();
    } catch (err) {
      setLastSendError(err instanceof Error ? err.message : "Request failed");
    } finally {
      setAwaitingAssistant(false);
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void send();
    }
  }

  const list = connectors || [];
  const sourceList = useMemo(
    () =>
      list.filter((c) => {
        const t = (c.connector_type || "").trim().toLowerCase();
        if (t === "market_analysis" || t === "capability_market") return false;
        // Alpha Vantage template connectors are setup/inventory resources, not chat feed rails.
        if ((c.name || "").trim().toLowerCase().startsWith("alpha vantage")) return false;
        return true;
      }),
    [list],
  );

  function tryInterceptMarketAnalysis(message: string): boolean {
    const TICKER_RE = /\b([A-Z]{1,5})\b|\$([A-Z]{1,5})\b/;
    const tickerMatch = message.match(TICKER_RE);
    const low = message.toLowerCase();
    const hasMarketKeywords = [
      "analyse",
      "analyze",
      "analysis",
      "stock",
      "buy",
      "sell",
      "hold",
      "price target",
      "earnings",
    ].some((k) => low.includes(k));
    if (!tickerMatch || !hasMarketKeywords) return false;
    const ticker = String(tickerMatch[1] || tickerMatch[2] || "")
      .trim()
      .toUpperCase();
    if (!ticker) return false;
    setMarketPanelTicker(ticker);
    setMarketPanelOpen(true);
    return true;
  }

  function renderInlineWithCites(text: string, citeMax: number): ReactNode {
    if (citeMax < 1) return text;
    const re = /\[([0-9,\s]+)\]/g;
    const parts: ReactNode[] = [];
    let last = 0;
    let m: RegExpExecArray | null;
    let frag = 0;
    const renderCiteLink = (n: number): ReactNode => (
      <a
        key={`cite-${frag++}`}
        href={`#ctx-cite-${n}`}
        className="rp-cite-link"
        title={`Source ${n} in Context`}
        onClick={(e) => {
          e.preventDefault();
          setRightTab("context");
          setSessionContextListOpen(true);
          const hit = displayedRetrieval[n - 1];
          const cid = (hit?.connector_id || "").trim();
          if (cid) {
            setCtxSourceFolded((p) => ({ ...p, [cid]: false }));
          }
          setFocusedCite(n);
          window.requestAnimationFrame(() => {
            window.requestAnimationFrame(() => {
              document.getElementById(`ctx-cite-${n}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
            });
          });
        }}
      >
        [{n}]
      </a>
    );

    while ((m = re.exec(text)) !== null) {
      if (m.index > last) parts.push(text.slice(last, m.index));
      const rawGroup = m[1] || "";
      const tokens = rawGroup.split(",").map((t) => t.trim()).filter(Boolean);
      const nums = tokens.map((t) => Number.parseInt(t, 10));
      const allNumeric = nums.every((n) => Number.isFinite(n));
      if (allNumeric && nums.length > 0) {
        const inRange = nums.every((n) => n >= 1 && n <= citeMax);
        if (inRange) {
          nums.forEach((n, idx) => {
            if (idx > 0) parts.push(", ");
            parts.push(renderCiteLink(n));
          });
        } else {
          parts.push(m[0]);
        }
      } else {
        parts.push(m[0]);
      }
      last = m.index + m[0].length;
    }
    if (last < text.length) parts.push(text.slice(last));
    return parts.length ? parts : text;
  }

  function renderAssistantContent(content: string, citeMax = 0) {
    const sections = content.split(/\n\s*\n/).filter((s) => s.trim().length > 0);
    return sections.map((section, idx) => {
      const lines = section.split("\n").map((l) => l.trim()).filter(Boolean);
      const isPipeTable = lines.length >= 2 && lines.every((l) => l.startsWith("|") && l.endsWith("|"));
      if (isPipeTable) {
        const rows = lines.map((l) => l.slice(1, -1).split("|").map((c) => c.trim()));
        const [header, ...body] = rows;
        return (
          <div key={`t-${idx}`} className="tblock">
            <table>
              <thead>
                <tr>{header.map((h, i) => <th key={i}>{h}</th>)}</tr>
              </thead>
              <tbody>
                {body.map((r, ri) => (
                  <tr key={ri}>{r.map((c, ci) => <td key={ci}>{c}</td>)}</tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      }

      const statPairs = lines
        .map((l) => l.match(/^([A-Za-z][A-Za-z0-9\s/_-]{1,40}):\s+(.+)$/))
        .filter((m): m is RegExpMatchArray => Boolean(m));
      if (statPairs.length >= 2) {
        return (
          <div key={`s-${idx}`} className="scard">
            {statPairs.map((m, i) => (
              <div key={i} className="scard-row">
                <span className="scard-k">{m[1]}</span>
                <span className="scard-v">{renderInlineWithCites(m[2], citeMax)}</span>
              </div>
            ))}
          </div>
        );
      }

      return (
        <p key={`p-${idx}`} className="prose">
          {section.split("\n").map((line, li) => (
            <span key={li}>
              {li > 0 ? <br /> : null}
              {renderInlineWithCites(line, citeMax)}
            </span>
          ))}
        </p>
      );
    });
  }

  function renderTurnReport(assistant: ChatMessage, _assistantIdx: number, _userTurn: ChatMessage | null) {
    const retrieval = assistant.retrieval || [];
    const metaLine = formatReportMeta(retrieval);
    const citeMax = retrieval.length;

    return (
      <div className="rp-answer-card">
        <div className="rp-answer-card-hd">
          <div className="ai-hd rp-ai-hd-row">
            <div className="ai-logo" />
            <div className="ai-name">SENTIENT</div>
            <div className="ai-meta">{metaLine}</div>
          </div>
        </div>
        <div className="rp-answer-card-body">
          <div className="rp-turn-prose">{renderAssistantContent(assistant.content, citeMax)}</div>
          <div className="rp-answer-explore">
            <div className="rp-answer-explore-row">
              <div className="rp-answer-explore-copy">
                <span className="rp-answer-explore-h">More asks</span>
                <span className="rp-answer-explore-sub">Example workflows — opens a sheet with short questions.</span>
              </div>
              <button
                type="button"
                className="rp-prompt-lib-trigger"
                disabled={!chatSessionId || sessionMessagesLoading}
                onClick={() => setAnalystLibOpen(true)}
              >
                Prompt library
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const centerTailFailedUser =
    !awaitingAssistant &&
    messages.length > 0 &&
    messages[messages.length - 1].role === "user" &&
    !!lastSendError;

  const centerAssistantIdxForView =
    awaitingAssistant || centerTailFailedUser ? null : selectedAssistantForContext;

  return (
    <div className="research-app">
      <div
        className={`rp-left-wrap${leftRailCollapsed ? " rp-left-wrap--collapsed" : ""}`}
        style={
          leftRailCollapsed
            ? { width: 40, minWidth: 40, flexBasis: 40 }
            : {
                width: leftRailWidth,
                minWidth: 220,
                maxWidth: 560,
                flexBasis: leftRailWidth,
              }
        }
      >
        {leftRailCollapsed ? (
          <button
            type="button"
            className="rp-left-reveal"
            onClick={() => setLeftRailCollapsed(false)}
            aria-label="Show sources and scope panel"
            title="Show sources panel (slides open from the left)"
          >
            <span className="rp-left-reveal-mark" aria-hidden>
              <svg className="rp-left-reveal-ic" viewBox="0 0 24 24" width="22" height="22" aria-hidden focusable="false">
                <path
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M11 7l4 5-4 5M6 7l4 5-4 5"
                />
              </svg>
            </span>
            <span className="rp-left-reveal-text">Research Controls</span>
          </button>
        ) : (
          <>
            <aside className="rp-left">
              <div className="panel-head">
                <button
                  type="button"
                  className="rp-left-collapse-btn"
                  onClick={() => setLeftRailCollapsed(true)}
                  aria-label="Hide sources panel"
                  title="Hide panel (more room for chat)"
                >
                  ‹
                </button>
                <span className="panel-label">Research Controls</span>
              </div>
              <div className="scope-tabs" role="tablist" aria-label="Left panel sections">
                <button
                  type="button"
                  role="tab"
                  aria-selected={leftRailTab === "topics"}
                  className={`scope-tab-btn${leftRailTab === "topics" ? " scope-tab-btn--active" : ""}`}
                  onClick={() => setLeftRailTab("topics")}
                >
                  Topic Rules
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={leftRailTab === "sources"}
                  className={`scope-tab-btn${leftRailTab === "sources" ? " scope-tab-btn--active" : ""}`}
                  onClick={() => setLeftRailTab("sources")}
                >
                  Feed Sources
                </button>
              </div>
              {leftRailTab === "topics" ? (
              <div className="panel-scope-research">
          <section className="scope-block" aria-labelledby="scope-add-heading">
            <div className="scope-block-hd">
              <h2 id="scope-add-heading" className="scope-block-title">
                Add research filters
              </h2>
              <p className="scope-block-hint">
                <strong>Apply</strong> adds terms used for Topic Rules previews, matched links, and chat retrieval. They do{" "}
                <strong>not</strong> change ingest tags on feeds — manage those under Feed Sources.
                {selectedIds.length > 0 ? (
                  <span className="scope-inline-meta"> {selectedIds.length} feed(s) in scope.</span>
                ) : null}
              </p>
            </div>
            <div className="panel-bulk-kw">
              <input
                className="bulk-kw-in"
                placeholder="e.g. climate, OPEC, elections…"
                value={bulkTopicDraft}
                onChange={(e) => setBulkTopicDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== "Enter") return;
                  e.preventDefault();
                  addResearchTopicsFromBulk();
                }}
                aria-label="Research topic filters to apply in scope"
                title="Separate with comma, semicolon, or newline. Stored in this browser for Topic Rules + answers."
              />
              <button
                type="button"
                className="bulk-kw-go"
                disabled={!bulkTopicDraft.trim() || selectedIds.length === 0}
                onClick={() => addResearchTopicsFromBulk()}
              >
                Apply
              </button>
            </div>
            {bulkApplyToast && (
              <div className="scope-apply-toast" role="status">
                <span className="scope-apply-toast-txt">{bulkApplyToast}</span>
                <button
                  type="button"
                  className="scope-apply-toast-dismiss icon-btn"
                  onClick={() => setBulkApplyToast(null)}
                  aria-label="Dismiss notice"
                >
                  ×
                </button>
              </div>
            )}
          </section>

          <section className="scope-block" aria-labelledby="scope-tags-heading">
            <div className="scope-block-hd">
              <h2 id="scope-tags-heading" className="scope-block-title">
                Research filters
              </h2>
              <p className="scope-block-hint">
                These terms scope Topic Rules previews and chat answers. Per-feed ingest tags live on the Feed Sources tab.
              </p>
            </div>
            {selectedIds.length === 0 ? (
              <p className="scope-empty rp-muted">Turn on at least one feed using the toggle on each card.</p>
            ) : researchTopicTerms.length === 0 ? (
              <p className="scope-empty rp-muted">No filters yet. Add terms above (with at least one feed in scope).</p>
            ) : (
              <div className="scope-chip-row scope-chip-row--wrap" aria-label="Research topic filters">
                {researchTopicTerms.map((t) => (
                  <span key={t} className="scope-chip scope-chip--removable">
                    <span className="scope-chip-txt">{t}</span>
                    <button
                      type="button"
                      className="scope-chip-remove"
                      title={`Remove “${t}” from research filters`}
                      aria-label={`Remove filter ${t}`}
                      onClick={() => removeResearchTopic(t)}
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            )}
            {showLiveHeadlineCounts ? (
              <div className="scope-live-counts" aria-labelledby="scope-live-heading">
                <h3 id="scope-live-heading" className="scope-block-title scope-block-title--sub">
                  Tag match totals
                </h3>
                <p className="scope-block-hint scope-block-hint--tight">
                  Live RSS rows vs your research filters (previews on this tab use the same terms).
                </p>
                <div className="scope-match-panel">
                  <div className="scope-match-strip" role="group" aria-label="Headline totals from live previews">
                    <div className="scope-match-chip scope-match-chip--accent">
                      <span className="scope-match-chip-k">Matched</span>
                      <span className="scope-match-chip-v">
                        {scopeKeywordMatchSnapshot.sourcesWithOkPreview > 0 ? scopeKeywordMatchSnapshot.matchedSum : "—"}
                      </span>
                    </div>
                    <div className="scope-match-chip">
                      <span className="scope-match-chip-k">Fetched</span>
                      <span className="scope-match-chip-v">
                        {scopeKeywordMatchSnapshot.sourcesWithOkPreview > 0 ? scopeKeywordMatchSnapshot.fetchedSum : "—"}
                      </span>
                    </div>
                    <div className="scope-match-chip">
                      <span className="scope-match-chip-k">Ready</span>
                      <span className="scope-match-chip-v">
                        {scopeKeywordMatchSnapshot.sourcesWithOkPreview}/{scopeKeywordMatchSnapshot.scopeCount}
                      </span>
                    </div>
                  </div>
                  <p className="scope-match-meta rp-muted">
                    {scopeKeywordMatchSnapshot.previewLoadingCount > 0 && "Loading… "}
                    {scopeKeywordMatchSnapshot.previewLoadingCount === 0 &&
                      scopeKeywordMatchSnapshot.sourcesWithOkPreview === 0 &&
                      `No preview yet for ${scopeKeywordMatchSnapshot.scopeCount} feed(s).`}
                    {scopeKeywordMatchSnapshot.previewLoadingCount === 0 &&
                      scopeKeywordMatchSnapshot.sourcesWithOkPreview > 0 &&
                      `${scopeKeywordMatchSnapshot.matchedSum} tag hits · ${scopeKeywordMatchSnapshot.fetchedSum} rows · ${scopeKeywordMatchSnapshot.sourcesWithOkPreview} feed(s).`}
                    {scopeKeywordMatchSnapshot.scopeCount > scopeKeywordMatchSnapshot.sourcesWithOkPreview &&
                      scopeKeywordMatchSnapshot.previewLoadingCount === 0 &&
                      " Some feeds not loaded yet."}
                  </p>
                  <p
                    className={`scope-freshness${scopePreviewFreshness.stale ? " scope-freshness--stale" : ""}`}
                    role="status"
                  >
                    {scopePreviewFreshness.status}
                    <span className="scope-freshness-detail">{scopePreviewFreshness.detail}</span>
                  </p>
                  <button
                    type="button"
                    className="scope-refresh-preview-btn"
                    disabled={scopePreviewRefreshBusy || selectedIds.length === 0}
                    onClick={() => void refreshPreviewMatchForAllInScope()}
                  >
                    {scopePreviewRefreshBusy ? "Fetching…" : "Refresh counts"}
                  </button>
                </div>
                <div className="scope-match-links">
                  <h3 className="scope-block-title scope-block-title--sub">Matched links by topic</h3>
                  {scopeMatchedRowsByTopic.length === 0 ? (
                    <p className="scope-empty rp-muted">No research filters in scope yet. Add filters above, then refresh counts.</p>
                  ) : (
                    <div className="ctx-list">
                      {scopeMatchedRowsByTopic.map((group) => (
                        <section key={group.topic} className="ctx-src-block">
                          <div className="ctx-src-head">
                            <span className="ctx-src-name">{group.topic}</span>
                            <span className="ctx-src-type">{group.sources.reduce((n, s) => n + s.rows.length, 0)}</span>
                          </div>
                          {group.sources.length === 0 ? (
                            <p className="scope-empty rp-muted scope-empty--tight">No matching rows for this topic in current live fetch.</p>
                          ) : null}
                          {group.sources.map((src) => (
                            <div key={`${group.topic}::${src.connectorId}`}>
                              <div className="scope-topic-subhd">{src.connectorName}</div>
                              <div className="sig-preview">
                                {src.rows.map((item, idx) => (
                                  <div
                                    key={`${group.topic}::${src.connectorId}::${item.url?.trim() || `${idx}::${item.title}`}`}
                                    className="sig-item"
                                  >
                                    <div className="sig-bullet" aria-hidden />
                                    <div className="sig-txt">
                                      {item.url ? (
                                        <a href={item.url} target="_blank" rel="noreferrer">
                                          {item.title}
                                        </a>
                                      ) : (
                                        item.title
                                      )}
                                      {item.matched_keywords.length > 0 ? (
                                        <span className="sig-kw"> · {item.matched_keywords.join(", ")}</span>
                                      ) : null}
                                    </div>
                                    <button
                                      type="button"
                                      className="sig-ask-btn"
                                      title="Put a draft question about this headline in the composer"
                                      onClick={() => injectTitle(item.title)}
                                    >
                                      Ask
                                    </button>
                                  </div>
                                ))}
                              </div>
                            </div>
                          ))}
                        </section>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            ) : null}
          </section>
        </div>
              ) : null}
              {leftRailTab === "sources" && pollNotice && (
                <div className="src-error rp-left-notice" style={{ fontSize: 12 }}>
                  {pollNotice}
                </div>
              )}
              {leftRailTab === "sources" ? (
              <div className="left-feeds-rail">
                <div className="left-feeds-actions">
                  <span className="left-feeds-actions-title">Feeds</span>
                  {canManageSources ? (
                    <Link to={addSourcesHref} className="icon-btn" title="Add source" aria-label="Add source">
                      +
                    </Link>
                  ) : null}
                </div>
                <button
                  type="button"
                  className="left-feeds-collapse-hd"
                  aria-expanded={feedsSectionOpen}
                  title={
                    feedsSectionOpen
                      ? "Collapse feed list (more room for scope above)"
                      : "Expand to show sources — scroll the list here"
                  }
                  onClick={() => setFeedsSectionOpen((o) => !o)}
                >
                  <span className="left-feeds-chevron" aria-hidden>
                    {feedsSectionOpen ? "▾" : "▸"}
                  </span>
                  <span className="left-feeds-title-wrap">
                    <span className="left-feeds-title">Feeds</span>
                    {!feedsSectionOpen && sourceList.length > 0 && (
                      <span className="left-feeds-sub">Tap to show list · scroll inside</span>
                    )}
                  </span>
                  <span className="left-feeds-count">{sourceList.length}</span>
                </button>
                {feedsSectionOpen ? (
                  <div className="left-scroll">
          {connectorsError && (
            <div className="src-error" style={{ marginBottom: 10 }}>
              Could not load sources: {connectorsError instanceof Error ? connectorsError.message : "unknown error"}. Check
              that the API is up and you are using the same origin as the UI (e.g. http://localhost:5174 with Docker).
            </div>
          )}
          {!connectorsError && !connectorsLoading && sourceList.length === 0 && (
            <div className="rp-empty-sources">
              <p>No sources configured.</p>
              <Link to={addSourcesHref}>Add a connector</Link> to poll RSS or APIs.
            </div>
          )}
          {connectorsLoading && !connectorsError && (
            <p className="rp-muted" style={{ padding: "8px 0" }}>
              Loading sources…
            </p>
          )}
          {sourceList.map((c) => {
            const open = !!expanded[c.id];
            const err = c.last_poll_status === "error";
            const pv = previewByConn[c.id];
            const loadingPv = !!previewLoading[c.id];
            const rawPreviewItems = pv?.items || [];
            const countForKeyword = (term: string): number => {
              const fromMap = pv?.keyword_match_counts?.[term];
              if (typeof fromMap === "number") return fromMap;
              if (!pv?.items?.length) return 0;
              const n = term.trim().toLowerCase();
              if (!n) return 0;
              let count = 0;
              for (const item of pv.items) {
                if ((item.matched_keywords || []).some((k) => k.trim().toLowerCase() === n)) count += 1;
              }
              return count;
            };
            const stored = typeof c.signal_count === "number" ? c.signal_count : null;
            const countLabel = err
              ? "error"
              : loadingPv
                ? "…"
                : open
                  ? pv?.ok === false
                    ? "!"
                    : pv != null
                      ? String(pv.matched_count)
                      : stored != null
                        ? String(stored)
                        : "—"
                  : stored != null
                    ? String(stored)
                    : "—";
            return (
              <div key={c.id} className={`src-card${open ? " open" : ""}`}>
                <div className="src-top" onClick={() => toggleExpanded(c.id)}>
                  <div className={`src-ic ${typeIconClass(c.connector_type)}`}>{typeLabel(c.connector_type)}</div>
                  <div className="src-name">
                    <span className="src-name-txt">{c.name}</span>
                    {selectedIds.includes(c.id) && keywordsByConn[c.id] !== undefined && (
                      <span
                        className="src-topic-badge"
                        title={`${keywordsByConn[c.id]!.length} ingest tag(s) on this connector (used when polling/ingesting). Right-hand number = signals stored in DB.`}
                      >
                        {keywordsByConn[c.id]!.length}
                      </span>
                    )}
                  </div>
                  <div
                    className={`src-count${err ? " src-count--err" : ""}`}
                    title={
                      loadingPv
                        ? "Loading live preview…"
                        : open && pv?.ok
                          ? `Live fetch: ${pv.fetched_total} items, ${pv.matched_count} keyword matches (preview). Stored signals in DB for this connector: ${stored ?? 0}.`
                          : open && pv?.ok === false
                            ? "Preview failed — expand message in panel"
                            : stored === 0
                              ? "0 signals stored for this connector yet — poll the feed or run ingest; the number is not hidden."
                              : `Stored signals in database for this connector: ${stored}. Expand for live RSS preview.`
                    }
                  >
                    {countLabel}
                  </div>
                  <button
                    type="button"
                    className={`src-toggle${selectedIds.includes(c.id) ? " on" : ""}`}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      toggleScope(c.id);
                    }}
                    aria-label="Include in chat scope"
                  />
                </div>
                {open && (
                  <div className="src-body">
                    <>
                    {err && c.last_poll_message && (
                      <div className="src-error">Connection failed. {c.last_poll_message}</div>
                    )}
                    <div className="kw-wrap">
                      {(keywordsByConn[c.id] || []).map((k) => (
                        <span key={k.id} className="kw">
                          {k.term}
                          {pv?.ok ? (
                            <span className="kw-count" title={`Live rows containing this tag: ${countForKeyword(k.term)}`}>
                              {" "}
                              ({countForKeyword(k.term)})
                            </span>
                          ) : null}
                          <span
                            className="kw-x"
                            title="Remove this tag from this source only"
                            onClick={() => void removeKeyword(c.id, k.id)}
                            role="button"
                            tabIndex={0}
                          >
                            ×
                          </span>
                        </span>
                      ))}
                    </div>
                    <div className="kw-input-row">
                      <input
                        className="kw-in"
                        placeholder="Add ingest tag…"
                        value={kwDraft[c.id] || ""}
                        onChange={(e) => setKwDraft((p) => ({ ...p, [c.id]: e.target.value }))}
                        onKeyDown={(e) => e.key === "Enter" && void addKeyword(c.id)}
                      />
                      <button type="button" className="kw-add" disabled={!canMutate} onClick={() => void addKeyword(c.id)}>
                        +
                      </button>
                    </div>
                    {healthInfo?.user_auth_enabled && !canMutate && (
                      <div className="field-error">Sign in (top right) to manage your feeds. Owner tools live under the gear → Setup.</div>
                    )}
                    {healthInfo?.admin_auth_required && !healthInfo?.user_auth_enabled && !canMutate && (
                      <div className="field-error">Set the browser token under Setup → System (must match server ADMIN_TOKEN), or sign in if user accounts are enabled.</div>
                    )}
                    <div className="sig-preview-hd rp-muted">
                      {loadingPv ? "Fetching feed (this can take up to a minute)…" : "Live fetch · all returned rows"}
                      {!loadingPv && pv && pv.ok && (
                        <span className="sig-preview-meta">
                          {" "}
                          ({pv.fetched_total} fetched)
                        </span>
                      )}
                    </div>
                    {!loadingPv && pv && !pv.ok && pv.error && (
                      <div className="src-error">Preview failed. {pv.error}</div>
                    )}
                    <div className="sig-preview">
                      {loadingPv && <p className="rp-muted" style={{ margin: "6px 0" }}>Loading…</p>}
                      {!loadingPv &&
                        rawPreviewItems.map((s, idx) => {
                          const rowIdx = idx;
                          const previewKey =
                            s.url && s.url.trim().length > 0
                              ? `${c.id}::${s.url.trim()}`
                              : `${c.id}::${idx}::${s.title}`;
                          return (
                        <div key={previewKey} className="sig-item">
                          <div
                            className="sig-pin-wrap"
                            title={
                              s.matches_keywords
                                ? "On by default for keyword matches — turn off to exclude from the next answer"
                                : "Prefer this article in the next answer (if it is already stored as a signal)"
                            }
                            onClick={(ev) => ev.stopPropagation()}
                            onKeyDown={(ev) => ev.stopPropagation()}
                          >
                            <input
                              type="checkbox"
                              checked={isPreferInNextAnswer(c.id, s, rowIdx)}
                              onChange={() => togglePreferInNextAnswer(c.id, s, rowIdx)}
                              onClick={(ev) => ev.stopPropagation()}
                              aria-label="Prefer in next answer"
                            />
                          </div>
                          <div className="sig-bullet" aria-hidden />
                          <div className="sig-txt">
                            {s.url ? (
                              <a href={s.url} target="_blank" rel="noreferrer">
                                {s.title}
                              </a>
                            ) : (
                              s.title
                            )}
                            {s.matched_keywords.length > 0 && (
                              <span className="sig-kw"> · {s.matched_keywords.join(", ")}</span>
                            )}
                          </div>
                          <button
                            type="button"
                            className="sig-ask-btn"
                            title="Put a draft question about this headline in the composer"
                            onClick={(ev) => {
                              ev.stopPropagation();
                              injectTitle(s.title);
                            }}
                          >
                            Ask
                          </button>
                        </div>
                          );
                        })}
                      {!loadingPv && pv?.ok && (pv.items || []).length === 0 && (
                        <p className="rp-muted" style={{ margin: "6px 0" }}>
                          No items returned (empty feed or parse issue).
                        </p>
                      )}
                    </div>
                    <button type="button" className="poll-btn" disabled={!canMutate || pollingId === c.id} onClick={() => void pollConnector(c.id)}>
                      {pollingId === c.id ? "Polling…" : "Poll now"}
                    </button>
                    </>
                  </div>
                )}
              </div>
            );
          })}
                  </div>
                ) : null}
              </div>
              ) : null}
            </aside>
            <div
              className="rp-resize-handle"
              role="separator"
              aria-orientation="vertical"
              aria-valuenow={leftRailWidth}
              aria-valuemin={220}
              aria-valuemax={560}
              tabIndex={0}
              title="Drag to resize · Arrow keys when focused"
              onMouseDown={onLeftResizePointerDown}
              onKeyDown={onLeftResizeKeyDown}
            />
          </>
        )}
      </div>

      <div className="rp-center">
        <div className="rp-center-topnav">
          <div className="rp-center-tools">
            <div className="rp-center-tools-copy">
              <span className="rp-center-tools-kicker">Capability</span>
              <span className="rp-center-tools-title">Market Analysis</span>
            </div>
            {!marketPanelOpen ? (
              <button
                type="button"
                className="rp-open-market"
                onClick={() => {
                  setMarketPanelOpen(true);
                  if (!marketPanelTicker) setMarketPanelTicker("NVDA");
                }}
              >
                Open analysis
              </button>
            ) : (
              <button type="button" className="rp-open-market rp-open-market--ghost" onClick={() => setMarketPanelOpen(false)}>
                Close panel
              </button>
            )}
          </div>
        </div>
        <div className="rp-center-body">
          {marketPanelOpen ? (
            <section className="rp-market-block" aria-label="Market analysis workbench">
              <div className="map-panel-outer">
                <MarketAnalysisPanel
                  initialTicker={marketPanelTicker}
                  modelOptions={sortedComposerModels}
                  defaultQuickModel={sortedComposerModels[0] || (healthInfo?.active_model ?? "") || ""}
                  defaultDeepModel={(healthInfo?.active_model ?? "").trim() || sortedComposerModels[0] || ""}
                  llmProvider={(healthInfo?.active_provider || "ollama").trim() || "ollama"}
                  allowModelOverride={isAdminUser}
                  onClose={() => {
                    setMarketPanelOpen(false);
                  }}
                  onComplete={() => {
                    void refreshConnectors();
                  }}
                />
              </div>
            </section>
          ) : null}
          <section
            className="rp-chat-stack"
            aria-labelledby={marketPanelOpen ? "rp-chat-heading" : undefined}
          >
            {marketPanelOpen ? (
              <h2 className="rp-block-title" id="rp-chat-heading">
                Research chat
              </h2>
            ) : null}
            <div className="msgs">
          {sessionMessagesLoading && messages.length === 0 ? (
            <p className="rp-muted" style={{ padding: 24 }}>
              Loading thread…
            </p>
          ) : null}
          {messages.length === 0 && !sessionMessagesLoading ? (
            <div className="chat-empty">
              <div className="empty-h">
                What do you want to <strong>know?</strong>
              </div>
              <p className="empty-sub">
                Short examples below send a compact question to the model. One reply at a time; older turns live under{" "}
                <strong>Session → History</strong>.
              </p>
              <AnalystPromptPickPanel
                disabled={!chatSessionId || sessionMessagesLoading}
                onPick={(prompt) => void send(undefined, prompt)}
              />
            </div>
          ) : null}
          {messages.length > 0 ? (
            <div className="rp-center-thread">
              {awaitingAssistant ? (
                <>
                  <div className="umsg">
                    <div className="ububble">{messages[messages.length - 1]?.content ?? ""}</div>
                  </div>
                  <div className="rp-thinking" aria-live="polite">
                    <span className="rp-thinking-dots" aria-hidden>
                      <span />
                      <span />
                      <span />
                    </span>
                    <span>Searching your signals…</span>
                  </div>
                </>
              ) : null}
              {centerTailFailedUser ? (
                <>
                  <div className="umsg">
                    <div className="ububble">{messages[messages.length - 1]?.content ?? ""}</div>
                  </div>
                  <div className="rp-send-error" role="alert">
                    {lastSendError}
                  </div>
                </>
              ) : null}
              {!awaitingAssistant && !centerTailFailedUser && centerAssistantIdxForView !== null ? (
                <div className="rp-turn-surface">
                  {(() => {
                    const aidx = centerAssistantIdxForView;
                    const assistant = messages[aidx];
                    if (!assistant || assistant.role !== "assistant") return null;
                    const uidx = aidx - 1;
                    const userMsg = uidx >= 0 && messages[uidx]?.role === "user" ? messages[uidx] : null;
                    return (
                      <>
                        {userMsg ? (
                          <div className="umsg">
                            <div className="ububble">{userMsg.content}</div>
                          </div>
                        ) : null}
                        <div className="amsg">{renderTurnReport(assistant, aidx, userMsg)}</div>
                      </>
                    );
                  })()}
                </div>
              ) : null}
              {!awaitingAssistant && !centerTailFailedUser && centerAssistantIdxForView === null && messages.length > 0 ? (
                <p className="rp-muted" style={{ padding: "12px 0" }}>
                  No assistant reply in this thread yet.
                </p>
              ) : null}
            </div>
          ) : null}
            </div>
          </section>
        </div>

        <div className="inp-area">
          <form onSubmit={send}>
            <div className="inp-wrap">
              <textarea
                className="the-input"
                placeholder="Ask anything across your sources…"
                rows={2}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={onKeyDown}
              />
              <div className="inp-bar inp-bar--split">
                <div className="inp-bar-left">
                  <div className="status-pill status-pill--composer" title="Model used for your next reply">
                    <span className="dot-live" aria-hidden />
                    <span>{displayChatModel}</span>
                  </div>
                  {showComposerPicker ? (
                    <label className="composer-model-field">
                      <span className="sr-only">Chat model</span>
                      <select
                        className="composer-model-select"
                        disabled={composerModelBusy}
                        value={composerModels?.preferred ? composerModels.preferred : ""}
                        onChange={(e) => void onComposerModelChange(e)}
                      >
                        <option value="">Instance default</option>
                        {sortedComposerModels.map((m) => (
                          <option key={m} value={m}>
                            {m}
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : null}
                </div>
                <button
                  type="submit"
                  className="send-btn"
                  disabled={!chatSessionId || sessionMessagesLoading || awaitingAssistant}
                >
                  Send ↵
                </button>
              </div>
            </div>
          </form>
        </div>
      </div>

      <aside className="rp-right" aria-label="Session context and history">
        <div className="panel-head rp-session-head">
          <span className="panel-label">Session</span>
        </div>
        <div className="rp-right-body">
          <div className="rp-session-tabs" role="tablist" aria-label="Session panel">
            <button
              type="button"
              role="tab"
              className={`rp-session-tab${rightTab === "context" ? " rp-session-tab--on" : ""}`}
              aria-selected={rightTab === "context"}
              data-tab-state={rightTab === "context" ? "active" : "inactive"}
              onClick={() => setRightTab("context")}
            >
              Context
            </button>
            <button
              type="button"
              role="tab"
              className={`rp-session-tab${rightTab === "history" ? " rp-session-tab--on" : ""}`}
              aria-selected={rightTab === "history"}
              data-tab-state={rightTab === "history" ? "active" : "inactive"}
              onClick={() => setRightTab("history")}
            >
              History
            </button>
            <button
              type="button"
              role="tab"
              className={`rp-session-tab${rightTab === "export" ? " rp-session-tab--on" : ""}`}
              aria-selected={rightTab === "export"}
              data-tab-state={rightTab === "export" ? "active" : "inactive"}
              onClick={() => setRightTab("export")}
            >
              Export
            </button>
          </div>

          {rightTab === "context" && (
            <>
              <p className="rp-context-lead-mini">
                {contextReplyIndex === null
                  ? "Signals used in this session"
                  : "Signals for the selected reply"}
              </p>
              {contextQuestionPreview ? (
                <p className="rp-context-q-preview" title={contextQuestionPreview}>
                  {contextQuestionPreview}
                </p>
              ) : null}
              {sessionMessagesLoading ? (
                <p className="rp-context-status">Loading your thread…</p>
              ) : selectedAssistantForContext !== null && hasUserMessaged ? (
                selectedIds.length === 0 ? (
                  <p className="rp-context-empty">
                    Select at least one source in scope on the left — context is listed per connector.
                  </p>
                ) : (
                  <>
                    <button
                      type="button"
                      className="rp-session-collapse-hd"
                      aria-expanded={sessionContextListOpen}
                      onClick={() => setSessionContextListOpen((o) => !o)}
                    >
                      <span className="rp-session-collapse-chev" aria-hidden>
                        {sessionContextListOpen ? "▾" : "▸"}
                      </span>
                      <span>Signal list</span>
                      <span className="rp-session-collapse-n">{displayedRetrieval.length}</span>
                    </button>
                    {sessionContextListOpen ? (
                      <div className="rp-context-by-src">
                        {contextSourcesLayout.map(({ connectorId, name, connectorType, rows }) => {
                          const srcFolded = ctxSourceFolded[connectorId] === true;
                          return (
                            <section key={connectorId} className="ctx-src-block">
                              <button
                                type="button"
                                className="ctx-src-head ctx-src-head--toggle"
                                aria-expanded={!srcFolded}
                                onClick={() =>
                                  setCtxSourceFolded((p) => ({
                                    ...p,
                                    [connectorId]: !p[connectorId],
                                  }))
                                }
                              >
                                <span className="ctx-src-head-chev" aria-hidden>
                                  {srcFolded ? "▸" : "▾"}
                                </span>
                                <span className="ctx-src-name">{name}</span>
                                <span className="ctx-src-type">{typeLabel(connectorType)}</span>
                                <span className="ctx-src-head-count">{rows.length}</span>
                              </button>
                              {!srcFolded ? (
                                rows.length === 0 ? (
                                  <p className="ctx-src-empty">No articles from this source were retrieved for this answer.</p>
                                ) : (
                                  <ul className="ctx-signal-list">
                                    {rows.map(({ hit: h, citeIdx }) => {
                                  const q = userQuestionLexical;
                                  const lex = queryLexicalOverlapForHit(h, q);
                                  const tier = compositeRelevanceTier(h, q, questionTokenCount);
                                  const tHit =
                                    typeof h.ingest_tag_overlap === "number" ? h.ingest_tag_overlap : 0;
                                  const showTrail =
                                    userContentForContextTurn.trim().length > 0 ||
                                    (h.matched_keywords && h.matched_keywords.length > 0);
                                  const matchedPreview = questionTermsMatchedInText(q, h.title || "", "").slice(0, 3);
                                  return (
                                    <li
                                      key={`${h.signal_id}-${citeIdx}`}
                                      id={`ctx-cite-${citeIdx + 1}`}
                                      className={`ctx-signal-card${
                                        focusedCite === citeIdx + 1 ? " ctx-signal-card--cite-active" : ""
                                      }`}
                                    >
                                      <div className="ctx-signal-title">
                                        <span className="ctx-signal-idx">[{citeIdx + 1}]</span>{" "}
                                        {h.url ? (
                                          <a href={h.url} target="_blank" rel="noreferrer">
                                            {h.title}
                                          </a>
                                        ) : (
                                          h.title
                                        )}
                                      </div>
                                      {showTrail ? (
                                        <div className="ctx-signal-relevance-compact">
                                          <span className={`rp-conf rp-conf--${tier}`}>{tierBadgeLabel(tier)}</span>
                                          <span className="ctx-signal-relevance-compact-sum" aria-hidden>
                                            {lex > 0
                                              ? `${lex} term${lex === 1 ? "" : "s"}${matchedPreview.length ? `: ${matchedPreview.join(", ")}` : ""}`
                                              : "No question terms in text"}
                                            {tHit > 0 ? ` · ${tHit} tag hit${tHit === 1 ? "" : "s"}` : ""}
                                          </span>
                                          <button
                                            type="button"
                                            className="ctx-trail-btn"
                                            title="See details for this source"
                                            aria-label="See details for this source"
                                            aria-haspopup="dialog"
                                            aria-expanded={
                                              contextTrail?.hit.signal_id === h.signal_id &&
                                              contextTrail.citeNumber === citeIdx + 1
                                            }
                                            onClick={() =>
                                              setContextTrail({
                                                citeNumber: citeIdx + 1,
                                                hit: h,
                                                question: userQuestionLexical,
                                              })
                                            }
                                          >
                                            <svg className="ctx-trail-ic" viewBox="0 0 16 16" width="14" height="14" aria-hidden focusable="false">
                                              <path
                                                fill="none"
                                                stroke="currentColor"
                                                strokeWidth="1.35"
                                                strokeLinecap="round"
                                                strokeLinejoin="round"
                                                d="M2.5 13.5V4.5M2.5 4.5h9M7 9.5l4.5-5"
                                              />
                                            </svg>
                                            <span className="ctx-trail-btn-lbl">See details</span>
                                          </button>
                                        </div>
                                      ) : null}
                                    </li>
                                  );
                                    })}
                                  </ul>
                                )
                              ) : null}
                            </section>
                          );
                        })}
                      </div>
                    ) : null}
                  </>
                )
              ) : !hasUserMessaged ? (
                <p className="rp-context-empty">Ask in the center; articles the model saw land here, grouped by source.</p>
              ) : assistantForContextEmpty && (assistantForContextEmpty.signal_ids_used?.length ?? 0) === 0 ? (
                <p className="rp-context-empty">
                  This reply did not attach stored articles. Widen <strong>In scope</strong>, add tags, or poll feeds.
                </p>
              ) : (
                <p className="rp-context-empty">No source list for this reply yet.</p>
              )}
            </>
          )}

          {rightTab === "history" && (
            <div className="rp-history-body">
              <p className="rp-context-lead-mini">Past sessions</p>
              {!chatSessionsList?.length ? (
                <p className="rp-context-empty rp-context-empty--tight">No saved sessions yet.</p>
              ) : (
                <ul className="rp-history-list rp-history-list--sessions">
                  {chatSessionsList.map((s) => (
                    <li key={s.id}>
                      <button
                        type="button"
                        className={`rp-history-row${s.id === chatSessionId ? " rp-history-row--active" : ""}`}
                        onClick={() => {
                          if (s.id === chatSessionId) return;
                          setContextReplyIndex(null);
                          setChatSessionId(s.id);
                          setRightTab("context");
                        }}
                      >
                        <span className="rp-history-q">{s.title || "Untitled"}</span>
                        <span className="rp-history-meta">
                          {s.id === chatSessionId ? "current" : "open"}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <p className="rp-context-lead-mini rp-context-lead-mini--spaced">Turns in this session</p>
              {contextHistoryEntries.length === 0 ? (
                <p className="rp-context-empty">No answers in this thread yet.</p>
              ) : (
                <ul className="rp-history-list">
                  {[...contextHistoryEntries].reverse().map((e) => (
                    <li key={e.assistantIdx}>
                      <button
                        type="button"
                        className={`rp-history-row${contextHistoryRowActive(e.assistantIdx) ? " rp-history-row--active" : ""}`}
                        onClick={() => {
                          setContextReplyIndex(e.assistantIdx);
                          setRightTab("context");
                        }}
                      >
                        <span className="rp-history-q">{e.userPreview}</span>
                        <span className="rp-history-meta">
                          Turn {e.turnIndex} · {e.signalCount > 0 ? `${e.signalCount} signals` : "no signals"}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {rightTab === "export" && (
            <div className={`rp-export-gated${!canExportSession ? " rp-export-gated--locked" : ""}`}>
              <div className="rp-export-body">
                <p className="rp-context-lead-mini">Export this session</p>
                <button
                  type="button"
                  className="rp-ex-btn"
                  disabled={!canExportSession || displayedRetrieval.length === 0}
                  onClick={() => void copyLineageJson()}
                >
                  {exportCopiedKind === "json" ? "✓ Copied" : "↓ JSON with lineage"}
                </button>
                <button
                  type="button"
                  className="rp-ex-btn"
                  disabled={!canExportSession || displayedRetrieval.length === 0}
                  onClick={() => downloadSignalsCsv()}
                >
                  ↓ CSV — signals used
                </button>
                <button
                  type="button"
                  className="rp-ex-btn"
                  disabled={!canExportSession || displayedRetrieval.length === 0}
                  onClick={() => downloadMarkdownReport()}
                >
                  ↓ Markdown report
                </button>
                {displayedRetrieval.length === 0 ? (
                  <p className="rp-context-empty rp-context-empty--tight">Nothing to export for this reply.</p>
                ) : null}
              </div>
              {!canExportSession && isFreeTierUser ? (
                <div className="rp-export-lock" aria-live="polite">
                  <div className="rp-export-lock-card">
                    <p className="rp-export-lock-kicker">Premium feature</p>
                    <p className="rp-export-lock-msg">
                      Export is available to premium and admin users. Free tier users can request access to upgrade.
                    </p>
                    <Link to="/request-access" className="rp-export-lock-cta">
                      Request access
                    </Link>
                  </div>
                </div>
              ) : null}
            </div>
          )}

          <div className="rp-context-foot">
            <p className="rp-context-foot-txt">
              {canExportSession
                ? "Export signals used in this reply from the Export tab (CSV / JSON / Markdown)."
                : "Open the Export tab to preview the layout. Export is unlocked for premium and admin users."}
            </p>
          </div>
        </div>

        <dialog
          ref={contextTrailDlgRef}
          className="ctx-trail-dlg"
          aria-labelledby="ctx-trail-title"
          onClose={() => setContextTrail(null)}
          onClick={(e) => {
            if (e.target === contextTrailDlgRef.current) contextTrailDlgRef.current?.close();
          }}
        >
          {contextTrail ? (
            <div className="ctx-trail-inner" onClick={(e) => e.stopPropagation()}>
              {(() => {
                const { citeNumber, hit, question } = contextTrail;
                const qToks = significantQueryTokensClient(question);
                const qCount = qToks.length;
                const tier = compositeRelevanceTier(hit, question, Math.max(qCount, 1));
                const inText = questionTermsMatchedInText(question, hit.title || "", "");
                const inTextMiss = questionTermsUnmatchedInText(question, hit.title || "", "");
                const tagsAll = hit.matched_keywords || [];
                const tagsHit = ingestTagsHitByQuestion(question, tagsAll);
                const tagsOther = tagsAll.filter((t) => !tagsHit.includes(t));
                const vs = hit.vector_score;
                return (
                  <>
                    <header className="ctx-trail-hd">
                      <div>
                        <h2 id="ctx-trail-title" className="ctx-trail-title">
                          <span className="ctx-trail-cite">[{citeNumber}]</span> Match trail
                        </h2>
                        <p className="ctx-trail-sub">{hit.title || "Untitled"}</p>
                      </div>
                      <button
                        type="button"
                        className="ctx-trail-close"
                        aria-label="Close match trail"
                        onClick={() => {
                          contextTrailDlgRef.current?.close();
                          setContextTrail(null);
                        }}
                      >
                        ×
                      </button>
                    </header>
                    <div className="ctx-trail-flow">
                      <section className="ctx-trail-step">
                        <div className="ctx-trail-step-h">
                          <span className="ctx-trail-dot" aria-hidden />
                          <span>Question tokens (lexical)</span>
                        </div>
                        <p className="ctx-trail-step-d">
                          {qCount
                            ? "Same token pass as retrieval: boilerplate stripped, common filler dropped, then whole-word match vs headline, excerpt, and ingest tags."
                            : "No contentful tokens left after stripping — tier uses ingest overlap and vector rank only."}
                        </p>
                        {qCount ? (
                          <div className="ctx-trail-chips">
                            {qToks.map((t) => (
                              <span
                                key={t}
                                className={`ctx-trail-chip${inText.includes(t) ? " ctx-trail-chip--hit" : " ctx-trail-chip--miss"}`}
                                title={inText.includes(t) ? "Hit in title/body" : "No hit in title/body"}
                              >
                                {t}
                              </span>
                            ))}
                          </div>
                        ) : null}
                      </section>
                      <section className="ctx-trail-step">
                        <div className="ctx-trail-step-h">
                          <span className="ctx-trail-dot" aria-hidden />
                          <span>Headline / excerpt scan</span>
                        </div>
                        <p className="ctx-trail-step-d">Whole-word matches in this article’s headline and excerpt.</p>
                        {inText.length ? (
                          <ul className="ctx-trail-list">
                            {inText.map((t) => (
                              <li key={t}>
                                <span className="ctx-trail-ok">✓</span> <code className="ctx-trail-code">{t}</code>
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <p className="ctx-trail-muted">No parsed question tokens appear in title/body.</p>
                        )}
                        {inTextMiss.length > 0 ? (
                          <p className="ctx-trail-muted ctx-trail-muted--tight">
                            Not in text: {inTextMiss.join(", ")}
                          </p>
                        ) : null}
                      </section>
                      <section className="ctx-trail-step">
                        <div className="ctx-trail-step-h">
                          <span className="ctx-trail-dot" aria-hidden />
                          <span>Ingest tags (connector gate)</span>
                        </div>
                        <p className="ctx-trail-step-d">Tags stored when this row matched your feeds’ topic rules.</p>
                        {tagsAll.length ? (
                          <div className="ctx-trail-chips ctx-trail-chips--tags">
                            {tagsHit.map((t) => (
                              <span key={`h-${t}`} className="ctx-trail-chip ctx-trail-chip--taghit" title="Question overlaps this tag">
                                {t}
                              </span>
                            ))}
                            {tagsOther.map((t) => (
                              <span key={`o-${t}`} className="ctx-trail-chip ctx-trail-chip--tagrest" title="No question token hit this tag">
                                {t}
                              </span>
                            ))}
                          </div>
                        ) : (
                          <p className="ctx-trail-muted">No ingest tags on this row.</p>
                        )}
                      </section>
                      <section className="ctx-trail-step">
                        <div className="ctx-trail-step-h">
                          <span className="ctx-trail-dot" aria-hidden />
                          <span>Vector retrieval</span>
                        </div>
                        <p className="ctx-trail-step-d">
                          {typeof vs === "number" && !Number.isNaN(vs)
                            ? `Similarity score from the embedding index: ${vs.toFixed(3)} (model-dependent).`
                            : "No vector score on this hit (e.g. keyword-only path)."}
                        </p>
                      </section>
                      <section className="ctx-trail-step ctx-trail-step--last">
                        <div className="ctx-trail-step-h">
                          <span className="ctx-trail-dot" aria-hidden />
                          <span>Composite badge</span>
                        </div>
                        <div className="ctx-trail-outro">
                          <span className={`rp-conf rp-conf--${tier}`}>{tierBadgeLabel(tier)}</span>
                          <span className="ctx-trail-outro-txt">
                            Combined from question↔text, question↔ingest tags, coverage ratio, and vector score — not
                            human editorial rank.
                          </span>
                        </div>
                      </section>
                    </div>
                  </>
                );
              })()}
            </div>
          ) : null}
        </dialog>
      </aside>

      <dialog
        ref={analystLibDlgRef}
        className="rp-prompt-lib-dlg"
        aria-labelledby="rp-prompt-lib-title"
        onClose={() => setAnalystLibOpen(false)}
        onClick={(e) => {
          if (e.target === analystLibDlgRef.current) {
            analystLibDlgRef.current?.close();
            setAnalystLibOpen(false);
          }
        }}
      >
        <div className="rp-prompt-lib-inner" onClick={(e) => e.stopPropagation()}>
          <header className="rp-prompt-lib-hd">
            <div>
              <h2 id="rp-prompt-lib-title" className="rp-prompt-lib-title">
                Prompt library
              </h2>
              <p className="rp-prompt-lib-sub">Pick a short example; answers stay grounded in your selected sources.</p>
            </div>
            <button
              type="button"
              className="rp-prompt-lib-close"
              aria-label="Close prompt library"
              onClick={() => {
                analystLibDlgRef.current?.close();
                setAnalystLibOpen(false);
              }}
            >
              ×
            </button>
          </header>
          <AnalystPromptPickPanel
            disabled={!chatSessionId || sessionMessagesLoading}
            onPick={(prompt) => void send(undefined, prompt)}
            onAfterPick={() => {
              setAnalystLibOpen(false);
              analystLibDlgRef.current?.close();
            }}
          />
        </div>
      </dialog>
    </div>
  );
}
