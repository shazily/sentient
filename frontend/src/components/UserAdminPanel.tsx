import type { FormEvent } from "react";
import { useState } from "react";
import useSWR from "swr";
import { apiDelete, apiGet, apiPatch, apiPost } from "../api";

type Row = {
  id: string;
  email: string;
  is_admin: boolean;
  is_active: boolean;
  subscription_tier: string;
  created_at: string | null;
};

const TIERS = ["free", "paid", "premium"] as const;

export function UserAdminPanel() {
  const { data, error, isLoading, mutate } = useSWR<Row[]>("/api/admin/users", apiGet);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [grantAdmin, setGrantAdmin] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [rowBusy, setRowBusy] = useState<string | null>(null);

  async function onCreate(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    setMsg(null);
    setBusy(true);
    try {
      await apiPost("/api/admin/users", { email: email.trim(), password, is_admin: grantAdmin });
      setMsg(`Created ${grantAdmin ? "administrator " : ""}premium account for ${email.trim()}.`);
      setEmail("");
      setPassword("");
      setGrantAdmin(false);
      void mutate();
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : "Request failed");
    } finally {
      setBusy(false);
    }
  }

  async function patchUser(id: string, body: Record<string, unknown>, okMsg: string) {
    setErr(null);
    setMsg(null);
    setRowBusy(id);
    try {
      await apiPatch(`/api/admin/users/${id}`, body);
      setMsg(okMsg);
      void mutate();
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : "Request failed");
    } finally {
      setRowBusy(null);
    }
  }

  async function deleteUser(id: string, label: string) {
    if (!window.confirm(`Permanently delete account ${label}? This cannot be undone.`)) return;
    setErr(null);
    setMsg(null);
    setRowBusy(id);
    try {
      await apiDelete(`/api/admin/users/${id}`);
      setMsg(`Removed ${label}.`);
      void mutate();
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : "Request failed");
    } finally {
      setRowBusy(null);
    }
  }

  function promptResetPassword(id: string, label: string) {
    const pw = window.prompt(`New password for ${label} (min 8 characters):`, "");
    if (pw === null) return;
    if (pw.length < 8) {
      setErr("Password must be at least 8 characters.");
      return;
    }
    void patchUser(id, { password: pw }, `Password updated for ${label}.`);
  }

  return (
    <div className="admin-panels">
      <section className="admin-panel">
        <div className="admin-panel-hd">
          <span className="panel-kicker">Provision</span>
          <h2>Create premium login</h2>
          <p className="admin-workspace-sub" style={{ marginTop: 6 }}>
            Creates a <strong>paid</strong> tier user with the password you set. Share credentials through a secure channel; passwords are
            not shown again.
          </p>
        </div>
        <form className="admin-form-grid" onSubmit={(e) => void onCreate(e)}>
          <label className="field field--wide">
            <span className="field-lbl">Email</span>
            <input type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} required />
          </label>
          <label className="field field--wide">
            <span className="field-lbl">Initial password</span>
            <input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} minLength={8} required />
          </label>
          <label className="field field--wide" style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <input type="checkbox" checked={grantAdmin} onChange={(e) => setGrantAdmin(e.target.checked)} />
            <span className="field-lbl" style={{ margin: 0 }}>
              Grant full Setup access (app administrator)
            </span>
          </label>
          {err ? <p className="field-error field--wide">{err}</p> : null}
          {msg ? <p className="connector-type-hint field--wide">{msg}</p> : null}
          <div className="field">
            <span className="field-lbl"> </span>
            <button type="submit" className="btn-primary" disabled={busy}>
              {busy ? "Creating…" : "Create premium user"}
            </button>
          </div>
        </form>
      </section>

      <section className="admin-panel admin-panel--list">
        <div className="admin-panel-hd">
          <span className="panel-kicker">Directory</span>
          <h2>Accounts</h2>
          <p className="admin-workspace-sub" style={{ marginTop: 6 }}>
            Reset password, change tier or admin flag, deactivate (blocks sign-in), or delete. You cannot remove the last active administrator.
          </p>
        </div>
        {isLoading && <p className="rp-muted">Loading…</p>}
        {error ? <p className="field-error">Could not load users.</p> : null}
        {!isLoading && !error && (
          <div className="provider-list admin-sublist">
            {(data || []).map((u) => (
              <article key={u.id} className="provider-row">
                <div className="provider-row-main">
                  <div className="provider-name">{u.email}</div>
                  <div className="provider-meta">
                    <span>{u.is_admin ? "Administrator" : "User"}</span>
                    <span>{!u.is_active ? "inactive" : u.subscription_tier}</span>
                    {u.created_at ? <span>{new Date(u.created_at).toLocaleDateString()}</span> : null}
                  </div>
                  <div className="user-admin-row-actions" style={{ marginTop: 10, display: "flex", flexWrap: "wrap", gap: 8 }}>
                    <label className="user-admin-inline">
                      <span className="sr-only">Subscription tier</span>
                      <select
                        className="the-input"
                        style={{ maxWidth: 120, fontSize: 12 }}
                        value={u.subscription_tier}
                        disabled={rowBusy === u.id}
                        onChange={(e) => {
                          const v = e.target.value;
                          if (v === u.subscription_tier) return;
                          void patchUser(u.id, { subscription_tier: v }, `Tier for ${u.email} set to ${v}.`);
                        }}
                      >
                        {TIERS.map((t) => (
                          <option key={t} value={t}>
                            {t}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="user-admin-inline" style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <input
                        type="checkbox"
                        checked={u.is_admin}
                        disabled={rowBusy === u.id}
                        onChange={(e) => void patchUser(u.id, { is_admin: e.target.checked }, `Admin flag updated for ${u.email}.`)}
                      />
                      <span className="rp-muted" style={{ fontSize: 12 }}>
                        Admin
                      </span>
                    </label>
                    <button
                      type="button"
                      className="btn-secondary"
                      disabled={rowBusy === u.id}
                      onClick={() => promptResetPassword(u.id, u.email)}
                    >
                      Set password
                    </button>
                    <button
                      type="button"
                      className="btn-secondary"
                      disabled={rowBusy === u.id}
                      onClick={() =>
                        void patchUser(
                          u.id,
                          { is_active: !u.is_active },
                          u.is_active ? `${u.email} deactivated.` : `${u.email} reactivated.`,
                        )
                      }
                    >
                      {u.is_active ? "Deactivate" : "Reactivate"}
                    </button>
                    <button type="button" className="btn-secondary" disabled={rowBusy === u.id} onClick={() => void deleteUser(u.id, u.email)}>
                      Delete
                    </button>
                  </div>
                </div>
              </article>
            ))}
            {data && data.length === 0 && <p className="rp-muted">No accounts yet.</p>}
          </div>
        )}
      </section>
    </div>
  );
}
