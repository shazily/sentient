import { Link } from "react-router-dom";
import useSWR from "swr";
import { apiGet } from "../api";
import { BlogChrome } from "../components/BlogChrome";

type Row = { slug: string; title: string; excerpt: string; published_at: string };

export function BlogIndex() {
  const { data, error, isLoading } = useSWR<Row[]>("/api/blog/posts", apiGet);

  return (
    <div className="blog-page">
      <BlogChrome />
      <div className="blog-shell">
        <header className="blog-hero">
          <p className="blog-kicker">All posts</p>
          <h1 className="blog-hero-title">SENTIENT Blog</h1>
          <p className="blog-hero-lead">
            Product notes, roadmap themes, and how signal-backed research fits together—same navigation pattern as our long-form
            articles.
          </p>
        </header>

        {isLoading ? <p className="blog-muted">Loading…</p> : null}
        {error ? <p className="blog-error">Could not load posts.</p> : null}
        {data && data.length === 0 ? <p className="blog-muted">No published posts yet.</p> : null}
        {data && data.length > 0 ? (
          <ul className="blog-list">
            {data.map((p) => (
              <li key={p.slug} className="blog-card">
                <Link to={`/blog/${p.slug}`} className="blog-card-link">
                  <span className="blog-card-title">{p.title}</span>
                  {p.excerpt ? <span className="blog-card-excerpt">{p.excerpt}</span> : null}
                  <time className="blog-card-meta" dateTime={p.published_at}>
                    {new Date(p.published_at).toLocaleDateString(undefined, {
                      year: "numeric",
                      month: "short",
                      day: "numeric",
                    })}
                  </time>
                </Link>
              </li>
            ))}
          </ul>
        ) : null}

        <p className="blog-footer-nav" style={{ marginTop: 28 }}>
          <Link to="/">← Research</Link>
        </p>
      </div>
    </div>
  );
}
