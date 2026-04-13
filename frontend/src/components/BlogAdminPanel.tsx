import { FormEvent, useState } from "react";
import { Link } from "react-router-dom";
import useSWR from "swr";
import { apiDelete, apiGet, apiPost } from "../api";

type Row = {
  id: string;
  slug: string;
  title: string;
  excerpt: string;
  published: boolean;
  published_at: string | null;
  updated_at: string;
};

export function BlogAdminPanel() {
  const { data, mutate, isLoading, error } = useSWR<Row[]>("/api/admin/blog/posts", apiGet);
  const [slug, setSlug] = useState("");
  const [title, setTitle] = useState("");
  const [excerpt, setExcerpt] = useState("");
  const [bodyMd, setBodyMd] = useState("");
  const [published, setPublished] = useState(false);
  const [busy, setBusy] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);

  async function createPost(e: FormEvent) {
    e.preventDefault();
    setFlash(null);
    setBusy(true);
    try {
      await apiPost("/api/admin/blog/posts", {
        slug: slug.trim(),
        title: title.trim(),
        excerpt: excerpt.trim(),
        body_md: bodyMd,
        published,
      });
      setSlug("");
      setTitle("");
      setExcerpt("");
      setBodyMd("");
      setPublished(false);
      setFlash("Post created.");
      await mutate();
    } catch (ex) {
      setFlash(ex instanceof Error ? ex.message : "Create failed");
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string) {
    if (!window.confirm("Delete this post and all comments?")) return;
    setFlash(null);
    try {
      await apiDelete(`/api/admin/blog/posts/${id}`);
      setFlash("Deleted.");
      await mutate();
    } catch (ex) {
      setFlash(ex instanceof Error ? ex.message : "Delete failed");
    }
  }

  return (
    <div className="admin-block">
      <span className="field-lbl">Blog</span>
      <p className="connector-type-hint" style={{ marginBottom: 12 }}>
        Public posts live at <code className="mono-pill">/blog</code> and <code className="mono-pill">/blog/your-slug</code>. Use
        lowercase slugs with hyphens only. Comments use Utterances (GitHub Issues): set{" "}
        <code className="mono-pill">VITE_UTTERANCES_REPO</code> at web build time and enable Issues on that repo.
      </p>
      {flash ? (
        <div className="auth-callout" style={{ marginBottom: 12 }} role="status">
          {flash}
        </div>
      ) : null}
      {error ? (
        <p className="auth-callout auth-callout--error" role="alert">
          {error instanceof Error ? error.message : "Could not load blog admin."}
        </p>
      ) : null}

      <form className="admin-form-grid" style={{ marginBottom: 24 }} onSubmit={(e) => void createPost(e)}>
        <label className="field">
          <span className="field-lbl">Slug *</span>
          <input value={slug} onChange={(e) => setSlug(e.target.value)} placeholder="e.g. release-notes-march" required />
        </label>
        <label className="field field--wide">
          <span className="field-lbl">Title *</span>
          <input value={title} onChange={(e) => setTitle(e.target.value)} required />
        </label>
        <label className="field field--wide">
          <span className="field-lbl">Excerpt</span>
          <input value={excerpt} onChange={(e) => setExcerpt(e.target.value)} />
        </label>
        <label className="field field--wide">
          <span className="field-lbl">Body (Markdown)</span>
          <textarea value={bodyMd} onChange={(e) => setBodyMd(e.target.value)} rows={12} style={{ fontFamily: "var(--mono)" }} />
        </label>
        <label className="field" style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <input type="checkbox" checked={published} onChange={(e) => setPublished(e.target.checked)} />
          <span className="field-lbl" style={{ margin: 0 }}>
            Published (visible on /blog)
          </span>
        </label>
        <div className="field">
          <span className="field-lbl">Create</span>
          <button type="submit" className="btn-primary" disabled={busy || !slug.trim() || !title.trim()}>
            {busy ? "Saving…" : "Create post"}
          </button>
        </div>
      </form>

      {isLoading ? <p className="rp-muted">Loading…</p> : null}
      {!isLoading && (!data || data.length === 0) ? <p className="rp-muted">No posts yet.</p> : null}
      {data && data.length > 0 ? (
        <div className="provider-list admin-sublist">
          {data.map((r) => (
            <article key={r.id} className="provider-row">
              <div className="provider-row-main">
                <div className="provider-name provider-name--sm">{r.title}</div>
                <div className="provider-meta">
                  <span>
                    <code className="mono-pill">{r.slug}</code>
                  </span>
                  <span>{r.published ? "published" : "draft"}</span>
                  <span>updated {new Date(r.updated_at).toLocaleString()}</span>
                </div>
              </div>
              <div style={{ display: "flex", gap: 8, flexShrink: 0 }}>
                <Link to={`/blog/${r.slug}`} className="btn-secondary" target="_blank" rel="noopener noreferrer">
                  View
                </Link>
                <button type="button" className="btn-secondary" onClick={() => void remove(r.id)}>
                  Delete
                </button>
              </div>
            </article>
          ))}
        </div>
      ) : null}
    </div>
  );
}
