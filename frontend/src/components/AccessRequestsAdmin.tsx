import type { FormEvent } from "react";
import { useState } from "react";
import useSWR from "swr";
import { apiGet, apiPost } from "../api";

type Row = {
  id: string;
  email: string;
  display_name: string;
  message: string;
  first_name?: string;
  last_name?: string;
  organization?: string;
  hear_about_us?: string;
  use_case?: string;
  created_at: string;
};

export function AccessRequestsAdmin() {
  const { data, mutate, isLoading } = useSWR<Row[]>("/api/admin/access-requests", apiGet);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [directEmail, setDirectEmail] = useState("");
  const [directBusy, setDirectBusy] = useState(false);
  const [detailRow, setDetailRow] = useState<Row | null>(null);

  async function approve(id: string) {
    setBusyId(id);
    setFlash(null);
    try {
      const res = await apiPost<{ invite_url?: string }>(`/api/admin/access-requests/${id}/invite`, {});
      const url = typeof res.invite_url === "string" ? res.invite_url : "";
      setFlash(url ? `Invite link (copy to user): ${url}` : "Invite created.");
      await mutate();
    } catch (ex) {
      setFlash(ex instanceof Error ? ex.message : "Approve failed");
    } finally {
      setBusyId(null);
    }
  }

  async function reject(id: string) {
    setBusyId(id);
    setFlash(null);
    try {
      await apiPost(`/api/admin/access-requests/${id}/reject`, {});
      await mutate();
    } catch (ex) {
      setFlash(ex instanceof Error ? ex.message : "Reject failed");
    } finally {
      setBusyId(null);
    }
  }

  async function directInvite(e: FormEvent) {
    e.preventDefault();
    setDirectBusy(true);
    setFlash(null);
    try {
      const res = await apiPost<{ invite_url?: string }>("/api/admin/signup-invites", { email: directEmail.trim() });
      const url = typeof res.invite_url === "string" ? res.invite_url : "";
      setFlash(url ? `Invite link: ${url}` : "Invite created.");
      setDirectEmail("");
      await mutate();
    } catch (ex) {
      setFlash(ex instanceof Error ? ex.message : "Invite failed");
    } finally {
      setDirectBusy(false);
    }
  }

  return (
    <div className="admin-block">
      <span className="field-lbl">Access requests</span>
      <p className="connector-type-hint" style={{ marginBottom: 12 }}>
        When <code className="mono-pill">PUBLIC_USER_REGISTRATION</code> is off, visitors use <strong>Request access</strong>. This
        list is the <strong>source of truth</strong> for captures. Approve to generate a one-time sign-up URL. Set{" "}
        <code className="mono-pill">PUBLIC_APP_URL</code> so links point at your real site.
      </p>
      {flash ? (
        <div className="auth-callout" style={{ marginBottom: 12 }} role="status">
          {flash}
        </div>
      ) : null}
      <form className="admin-form-grid" style={{ marginBottom: 16 }} onSubmit={(e) => void directInvite(e)}>
        <label className="field field--wide">
          <span className="field-lbl">Invite by email (no prior request)</span>
          <input value={directEmail} onChange={(e) => setDirectEmail(e.target.value)} type="email" placeholder="user@company.com" />
        </label>
        <div className="field">
          <span className="field-lbl">Create</span>
          <button type="submit" className="btn-secondary btn-admin" disabled={directBusy || !directEmail.trim()}>
            Generate invite
          </button>
        </div>
      </form>
      {isLoading ? <p className="rp-muted">Loading…</p> : null}
      {!isLoading && (!data || data.length === 0) ? <p className="rp-muted">No pending requests.</p> : null}
      {data && data.length > 0 ? (
        <div className="provider-list admin-sublist">
          {data.map((r) => (
            <article key={r.id} className="provider-row">
              <div className="provider-row-main">
                <div>
                  <div className="provider-name provider-name--sm">{r.email}</div>
                  <div className="provider-meta">
                    {r.display_name ? <span>{r.display_name}</span> : null}
                    <span>{new Date(r.created_at).toLocaleString()}</span>
                  </div>
                </div>
                <div style={{ display: "flex", gap: 8, flexShrink: 0 }}>
                  <button type="button" className="btn-secondary btn-admin" disabled={busyId === r.id} onClick={() => setDetailRow(r)}>
                    View
                  </button>
                  <button type="button" className="btn-primary btn-admin" disabled={busyId === r.id} onClick={() => void approve(r.id)}>
                    Approve
                  </button>
                  <button type="button" className="btn-secondary btn-admin" disabled={busyId === r.id} onClick={() => void reject(r.id)}>
                    Reject
                  </button>
                </div>
              </div>
            </article>
          ))}
        </div>
      ) : null}
      {detailRow ? (
        <div className="modal-overlay" role="presentation" onClick={() => setDetailRow(null)}>
          <div className="modal-card" role="dialog" aria-modal="true" aria-label="Access request details" onClick={(e) => e.stopPropagation()}>
            <h3>Access request details</h3>
            <div className="provider-list" style={{ marginTop: 10, gap: 8 }}>
              <div className="provider-meta">
                <span>Email: {detailRow.email}</span>
                <span>Submitted: {new Date(detailRow.created_at).toLocaleString()}</span>
              </div>
              {detailRow.first_name || detailRow.last_name ? (
                <p className="connector-type-hint">
                  <strong>Name:</strong> {[detailRow.first_name, detailRow.last_name].filter(Boolean).join(" ")}
                </p>
              ) : null}
              {detailRow.organization ? (
                <p className="connector-type-hint">
                  <strong>Organization:</strong> {detailRow.organization}
                </p>
              ) : null}
              {detailRow.use_case ? (
                <p className="connector-type-hint">
                  <strong>Use case:</strong> {detailRow.use_case}
                </p>
              ) : null}
              {detailRow.hear_about_us ? (
                <p className="connector-type-hint">
                  <strong>Hear about:</strong> {detailRow.hear_about_us}
                </p>
              ) : null}
              {detailRow.message ? (
                <p className="connector-type-hint">
                  <strong>Message:</strong> {detailRow.message}
                </p>
              ) : null}
            </div>
            <div className="modal-actions">
              <button type="button" className="btn-secondary btn-admin" onClick={() => setDetailRow(null)}>
                Close
              </button>
              <button
                type="button"
                className="btn-primary btn-admin"
                onClick={() => {
                  const id = detailRow.id;
                  setDetailRow(null);
                  void approve(id);
                }}
              >
                Approve
              </button>
              <button
                type="button"
                className="btn-secondary btn-admin"
                onClick={() => {
                  const id = detailRow.id;
                  setDetailRow(null);
                  void reject(id);
                }}
              >
                Reject
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
