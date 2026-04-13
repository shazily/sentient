import { useEffect, useRef } from "react";

const UTTERANCES_REPO = (import.meta.env.VITE_UTTERANCES_REPO || "").trim();

type Props = {
  /** Remount widget when route slug changes */
  routeKey: string;
};

/**
 * GitHub-issue comments via [Utterances](https://utteranc.es/).
 * Set `VITE_UTTERANCES_REPO` at build time (e.g. `owner/repo`); Issues must be enabled on that repo.
 */
export function UtterancesComments({ routeKey }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!UTTERANCES_REPO) return;
    const host = hostRef.current;
    if (!host) return;
    host.replaceChildren();
    const script = document.createElement("script");
    script.src = "https://utteranc.es/client.js";
    script.async = true;
    script.setAttribute("repo", UTTERANCES_REPO);
    script.setAttribute("issue-term", "pathname");
    script.setAttribute("theme", "preferred-color-scheme");
    script.setAttribute("crossorigin", "anonymous");
    host.appendChild(script);
    return () => {
      host.replaceChildren();
    };
  }, [routeKey, UTTERANCES_REPO]);

  if (!UTTERANCES_REPO) {
    return (
      <div className="blog-utterances-fallback" role="note">
        <p className="blog-muted">
          Comments use{" "}
          <a href="https://utteranc.es/" target="_blank" rel="noopener noreferrer">
            Utterances
          </a>{" "}
          (GitHub sign-in). Set build arg <code className="mono-pill">VITE_UTTERANCES_REPO</code> to <code className="mono-pill">org/repo</code>{" "}
          and enable <strong>Issues</strong> on that repository.
        </p>
      </div>
    );
  }

  return <div ref={hostRef} className="blog-utterances-host" />;
}
