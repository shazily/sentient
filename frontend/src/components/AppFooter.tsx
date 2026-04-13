import { Link } from "react-router-dom";
import useSWR from "swr";
import { apiGet } from "../api";

type Health = { access_requests_enabled?: boolean };

type AppFooterProps = {
  /** When false, hide the Request access link (e.g. signed-in users). */
  showRequestAccess?: boolean;
};

function LinkedInGlyph() {
  return (
    <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden focusable="false">
      <path
        fill="currentColor"
        d="M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.985v5.621H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433c-1.144 0-2.063-.926-2.063-2.065 0-1.138.92-2.063 2.063-2.063 1.14 0 2.064.925 2.064 2.063 0 1.139-.925 2.065-2.064 2.065zm1.782 13.019H3.555V9h3.564v11.452z"
      />
    </svg>
  );
}

export function AppFooter({ showRequestAccess: showRequestAccessProp }: AppFooterProps) {
  const { data: health } = useSWR<Health>("/api/health", apiGet, { refreshInterval: 120_000 });
  const showRequestAccess =
    showRequestAccessProp !== undefined
      ? showRequestAccessProp
      : health?.access_requests_enabled === true;
  const credit = (import.meta.env.VITE_SITE_CREDIT as string | undefined)?.trim();
  const linkedInUrl = (import.meta.env.VITE_LINKEDIN_URL as string | undefined)?.trim();

  return (
    <footer className="app-footer" aria-label="Site footer">
      <div className="site-footer-inner site-footer-inner--compact">
        <div className="site-footer-row site-footer-row--compact">
          <nav className="site-footer-links" aria-label="Footer navigation">
            <Link to="/">Research</Link>
            <Link to="/features">Features</Link>
            <Link to="/blog">Blog</Link>
            {showRequestAccess ? <Link to="/request-access">Request access</Link> : null}
            <Link to="/privacy">Privacy</Link>
            <Link to="/copyright">Copyright</Link>
          </nav>
          {credit || linkedInUrl ? (
            <div className="site-footer-mid">
              {credit ? <span className="site-footer-dev-txt">{credit}</span> : null}
              {linkedInUrl ? (
                <a
                  href={linkedInUrl}
                  className="site-footer-linkedin site-footer-linkedin--inline"
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label="LinkedIn (opens in new tab)"
                  title="LinkedIn"
                >
                  <LinkedInGlyph />
                </a>
              ) : null}
            </div>
          ) : null}
          <div className="site-footer-build">
            <span
              className="ui-build-stamp"
              title={
                __SENTIENT_UI_BUILD__
                  ? `App v${__SENTIENT_APP_VERSION__} · image build ${__SENTIENT_UI_BUILD__}`
                  : `App v${__SENTIENT_APP_VERSION__}`
              }
            >
              v{__SENTIENT_APP_VERSION__}
            </span>
          </div>
        </div>
        <p className="site-footer-oneline">
          <span className="site-footer-oneline-product">
            <strong>SENTIENT</strong> — grounded research chat over your own sources, with clear citations and optional premium
            features when your plan includes them.
          </span>
          <span className="site-footer-oneline-sep" aria-hidden>
            ·
          </span>
          <span className="site-footer-oneline-copy">
            © {new Date().getFullYear()} SENTIENT. All rights reserved.
          </span>
        </p>
      </div>
    </footer>
  );
}
