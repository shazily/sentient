import { useEffect, useMemo } from "react";
import ReactMarkdown from "react-markdown";
import { Link, useParams } from "react-router-dom";
import useSWR from "swr";
import { apiGet } from "../api";
import { BlogChrome } from "../components/BlogChrome";
import { UtterancesComments } from "../components/UtterancesComments";

const BLOG_AUTHOR = (import.meta.env.VITE_BLOG_AUTHOR_NAME || "Editorial").trim();

type PostPayload = {
  slug: string;
  title: string;
  excerpt: string;
  body_md: string;
  published_at: string;
};

export function BlogArticle() {
  const { slug: rawSlug } = useParams();
  const slug = (rawSlug || "").trim().toLowerCase();
  const key = slug ? `/api/blog/posts/${encodeURIComponent(slug)}` : null;
  const { data, error, isLoading } = useSWR<PostPayload>(key, apiGet);

  useEffect(() => {
    if (data?.title) document.title = `${data.title} · SENTIENT Blog`;
    return () => {
      document.title = "SENTIENT";
    };
  }, [data?.title]);

  const pageUrl = useMemo(() => {
    if (typeof window === "undefined" || !slug) return "";
    return `${window.location.origin}/blog/${slug}`;
  }, [slug]);

  const shareText = useMemo(() => (data?.title ? `${data.title} — SENTIENT` : "SENTIENT"), [data?.title]);

  async function copyLink() {
    if (!pageUrl) return;
    try {
      await navigator.clipboard.writeText(pageUrl);
    } catch {
      /* ignore */
    }
  }

  async function nativeShare() {
    if (!pageUrl || !data) return;
    const nav = navigator as Navigator & { share?: (opts: ShareData) => Promise<void> };
    if (!nav.share) {
      await copyLink();
      return;
    }
    try {
      await nav.share({ title: data.title, text: shareText, url: pageUrl });
    } catch {
      /* user cancelled */
    }
  }

  if (!slug) {
    return (
      <div className="blog-page">
        <BlogChrome />
        <div className="blog-shell">
          <p className="blog-muted">Missing article.</p>
          <Link to="/blog">All posts</Link>
        </div>
      </div>
    );
  }

  return (
    <div className="blog-page">
      <BlogChrome />
      <article className="blog-shell blog-article">
        {isLoading ? <p className="blog-muted">Loading…</p> : null}
        {error ? (
          <p className="blog-error">
            Could not load this post. <Link to="/blog">All posts</Link>
          </p>
        ) : null}

        {data ? (
          <>
            <p className="blog-article-kicker">
              <Link to="/blog">SENTIENT Blog</Link>
              <span aria-hidden> · </span>
              <span>Article</span>
            </p>

            <header className="blog-article-head">
              <h1>{data.title}</h1>
              <p className="blog-byline">
                By <strong>{BLOG_AUTHOR}</strong>
                <span aria-hidden> · </span>
                <span>SENTIENT</span>
                <span aria-hidden> · </span>
                <time dateTime={data.published_at}>
                  {new Date(data.published_at).toLocaleDateString(undefined, {
                    year: "numeric",
                    month: "long",
                    day: "numeric",
                  })}
                </time>
              </p>
              {data.excerpt ? <p className="blog-article-deck">{data.excerpt}</p> : null}
            </header>

            <div className="blog-prose">
              <ReactMarkdown>{data.body_md || ""}</ReactMarkdown>
            </div>

            <div className="blog-share" aria-label="Share">
              <span className="blog-share-lbl">Share</span>
              <button type="button" className="btn-secondary blog-share-btn" onClick={() => void copyLink()}>
                Copy link
              </button>
              <button type="button" className="btn-secondary blog-share-btn" onClick={() => void nativeShare()}>
                Share…
              </button>
              <a
                className="btn-secondary blog-share-btn"
                href={`https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(pageUrl)}`}
                target="_blank"
                rel="noopener noreferrer"
              >
                LinkedIn
              </a>
              <a
                className="btn-secondary blog-share-btn"
                href={`https://twitter.com/intent/tweet?url=${encodeURIComponent(pageUrl)}&text=${encodeURIComponent(shareText)}`}
                target="_blank"
                rel="noopener noreferrer"
              >
                X
              </a>
            </div>

            <section className="blog-comments" aria-labelledby="blog-comments-h">
              <h2 id="blog-comments-h">Comments</h2>
              <p className="blog-muted" style={{ marginBottom: 16, fontSize: 13 }}>
                Discussion via{" "}
                <a href="https://utteranc.es/" target="_blank" rel="noopener noreferrer">
                  Utterances
                </a>{" "}
                (GitHub sign-in). Each article maps to a GitHub issue by page path.
              </p>
              <UtterancesComments routeKey={`/blog/${slug}`} />
            </section>

            <p className="blog-footer-nav">
              <Link to="/blog">← All posts</Link>
            </p>
          </>
        ) : null}
      </article>
    </div>
  );
}
