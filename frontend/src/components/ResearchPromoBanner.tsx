import { useCallback, useEffect, useId, useState } from "react";
import { Link } from "react-router-dom";

const FEATURE_ITEMS: { title: string; body: string; icon: JSX.Element }[] = [
  {
    title: "Session export",
    body: "Download JSON lineage, CSV signals, and Markdown reports for compliance and review.",
    icon: (
      <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden>
        <path
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
          d="M12 3v12m0 0 4-4m-4 4-4-4M5 21h14"
        />
      </svg>
    ),
  },
  {
    title: "Model choice",
    body: "Pick the chat model that fits your workflow when your workspace enables composer options.",
    icon: (
      <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden>
        <path
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
          d="M4 7h16M4 12h10M4 17h7"
        />
      </svg>
    ),
  },
  {
    title: "Priority access",
    body: "Approved accounts unlock private sign-up and ongoing product updates tuned for research teams.",
    icon: (
      <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden>
        <path
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
          d="M12 3l2.4 5 5.4.8-3.9 3.8.9 5.4L12 15.9 7.2 18l.9-5.4L4 8.8l5.4-.8L12 3z"
        />
      </svg>
    ),
  },
  {
    title: "Sovereign-ready",
    body: "Designed for controlled data paths, audit-friendly exports, and operator-managed sources.",
    icon: (
      <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden>
        <path
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
          d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"
        />
      </svg>
    ),
  },
];

export function ResearchPromoBanner() {
  const [open, setOpen] = useState(false);
  const titleId = useId();
  const close = useCallback(() => setOpen(false), []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, close]);

  return (
    <>
      <div className="rp-access-banner" role="region" aria-label="Account access">
        <div className="rp-access-banner-row">
          <p className="rp-access-banner-line">
            <span className="rp-access-banner-line-strong">Your sources, retrieved content.</span> Ask against what you ingested from
            feeds and APIs—not a generic web crawl.
          </p>
          <div className="rp-access-banner-actions" aria-label="Access actions">
            <button type="button" className="rp-premium-features-btn rp-premium-features-btn--banner" onClick={() => setOpen(true)}>
              Premium features
            </button>
            <Link to="/request-access" className="rp-access-banner-cta rp-access-banner-cta--banner">
              Request access
            </Link>
          </div>
        </div>
      </div>

      {open ? (
        <div
          className="modal-overlay rp-premium-features-overlay"
          role="presentation"
          onClick={(e) => {
            if (e.target === e.currentTarget) close();
          }}
        >
          <div
            className="modal-card rp-premium-features-card"
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            onClick={(e) => e.stopPropagation()}
          >
            <h3 id={titleId}>Premium features</h3>
            <p className="rp-premium-features-context">
              Signal-backed research: bring in headlines and articles from feeds and APIs you choose, then ask questions tied to what was
              actually retrieved—not a generic web crawl pretending to be your corpus.
            </p>
            <p className="rp-premium-features-lead">
              Everything below is included or unlocked for approved workspaces — built for serious research and governance-friendly
              workflows.
            </p>
            <ul className="rp-premium-features-grid">
              {FEATURE_ITEMS.map((f) => (
                <li key={f.title} className="rp-premium-features-tile">
                  <span className="rp-premium-features-ic" aria-hidden>
                    {f.icon}
                  </span>
                  <div>
                    <span className="rp-premium-features-tile-title">{f.title}</span>
                    <p className="rp-premium-features-tile-body">{f.body}</p>
                  </div>
                </li>
              ))}
            </ul>
            <div className="modal-actions">
              <button type="button" className="btn-secondary" onClick={close}>
                Close
              </button>
              <Link to="/request-access" className="btn-primary rp-premium-features-cta-link" onClick={close}>
                Request access
              </Link>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
