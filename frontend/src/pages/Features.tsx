import type { ReactNode } from "react";
import { Link } from "react-router-dom";

function IcSources() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden>
      <path
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"
      />
    </svg>
  );
}

function IcChat() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden>
      <path
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M21 15a4 4 0 0 1-4 4H8l-5 3V7a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4z"
      />
    </svg>
  );
}

function IcCite() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden>
      <path
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M10 13a5 5 0 0 0 7.54.54M14 9a5 5 0 0 0-7.54-.54M6 6h3M6 18h3M6 12h8"
      />
    </svg>
  );
}

function IcExport() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden>
      <path
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M12 3v12m0 0 4-4m-4 4-4-4M5 21h14"
      />
    </svg>
  );
}

function IcShield() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden>
      <path
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"
      />
    </svg>
  );
}

function IcSpark() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden>
      <path
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M12 3v3m0 12v3M4.2 4.2l2.1 2.1m11.4 11.4 2.1 2.1M3 12h3m12 0h3M4.2 19.8l2.1-2.1m11.4-11.4 2.1-2.1"
      />
    </svg>
  );
}

function IcRoad() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden>
      <path
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M3 3v18h18M7 16l4-8 4 5 4-9"
      />
    </svg>
  );
}

type Tile = { title: string; body: string; icon: ReactNode };

const CURRENT: Tile[] = [
  {
    title: "Your sources, scoped",
    body: "Toggle feeds and APIs, apply topic tags at scale, and preview what matches before it influences an answer.",
    icon: <IcSources />,
  },
  {
    title: "Grounded answers",
    body: "Replies cite retrieved signals — headlines, excerpts, and metadata — so you can trace claims to real items.",
    icon: <IcCite />,
  },
  {
    title: "Session context & history",
    body: "Inspect what was used for each turn, pivot between replies, and keep a clear thread of your research session.",
    icon: <IcChat />,
  },
  {
    title: "Operator-ready setup",
    body: "Sources, models, and maintenance can be gated behind workspace login and admin tools when your org enables them.",
    icon: <IcShield />,
  },
];

const PREMIUM: Tile[] = [
  {
    title: "Session export",
    body: "JSON with lineage, CSV of signals used, and Markdown reports — ideal for reviews, compliance, and handoffs.",
    icon: <IcExport />,
  },
  {
    title: "Composer model choice",
    body: "When your plan includes it, pick from approved chat models (including managed Ollama-Native) without touching infra secrets.",
    icon: <IcSpark />,
  },
  {
    title: "Invitation-only access",
    body: "Request access flows and private sign-up links keep growth aligned with teams that actually run the product.",
    icon: <IcShield />,
  },
];

const ROADMAP: Tile[] = [
  {
    title: "Deeper automation",
    body: "Richer async pipelines, more connector families, and tighter hooks into your existing research stack.",
    icon: <IcRoad />,
  },
  {
    title: "Collaboration",
    body: "Shared workspaces, annotations on signals, and export templates tuned for analyst workflows.",
    icon: <IcChat />,
  },
  {
    title: "Evaluation & quality",
    body: "Built-in checks on coverage, duplicate risk, and citation strength so teams can trust what the model used.",
    icon: <IcCite />,
  },
];

function TileList({ items }: { items: Tile[] }) {
  return (
    <ul className="features-tile-grid">
      {items.map((t) => (
        <li key={t.title} className="features-tile">
          <span className="features-tile-ic" aria-hidden>
            {t.icon}
          </span>
          <div>
            <span className="features-tile-title">{t.title}</span>
            <p className="features-tile-body">{t.body}</p>
          </div>
        </li>
      ))}
    </ul>
  );
}

export function Features() {
  return (
    <div className="features-shell">
      <header className="features-hero">
        <div className="features-hero-inner">
          <p className="features-eyebrow">Product</p>
          <h1>What SENTIENT gives you</h1>
          <p className="features-hero-lead">
            SENTIENT helps you run <strong>signal-backed research</strong>: bring in headlines and articles from feeds and APIs you
            choose, then ask questions that stay tied to what was actually retrieved — not a generic web crawl pretending to be your
            corpus.
          </p>
          <div className="features-pill-row" aria-hidden>
            <span className="features-pill features-pill--accent">Today</span>
            <span className="features-pill">Premium</span>
            <span className="features-pill">Roadmap</span>
          </div>
        </div>
      </header>

      <div className="features-sections-grid">
        <section className="features-section" aria-labelledby="features-current">
          <div className="features-section-h">
            <span className="features-section-kicker" id="features-current">
              Current
            </span>
            <h2>Shipped in the product</h2>
          </div>
          <p className="features-section-lead">
            Everything here is live for workspaces running this build: sourcing, scoping, chat with citations, and session tooling.
          </p>
          <TileList items={CURRENT} />
        </section>

        <section className="features-section" aria-labelledby="features-premium">
          <div className="features-section-h">
            <span className="features-section-kicker" id="features-premium">
              Premium
            </span>
            <h2>When your plan unlocks more</h2>
          </div>
          <p className="features-section-lead">
            Premium tiers add export, model choice, and stricter access patterns — without changing the core idea: answers grounded in{" "}
            <em>your</em> retrieved material.
          </p>
          <TileList items={PREMIUM} />
        </section>

        <section className="features-section" aria-labelledby="features-roadmap">
          <div className="features-section-h">
            <span className="features-section-kicker" id="features-roadmap">
              Roadmap
            </span>
            <h2>Where we are headed</h2>
          </div>
          <p className="features-section-lead">
            Priorities evolve with early customers; this is the direction we are designing toward — deeper automation, teamwork, and
            measurable answer quality.
          </p>
          <TileList items={ROADMAP} />
        </section>
      </div>

      <div className="features-cta-row">
        <Link to="/request-access" className="rp-access-banner-cta">
          Request access
        </Link>
        <Link to="/" className="features-back">
          Back to Research
        </Link>
      </div>
    </div>
  );
}
