import type { FormEvent } from "react";
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import useSWR from "swr";
import { apiGet, apiPatch } from "../api";
import { AuthPageShell } from "../components/AuthPageShell";

type MeResponse = {
  authenticated?: boolean;
  user?: { email?: string } | null;
};

export function ChangePassword() {
  const navigate = useNavigate();
  const { data: me } = useSWR<MeResponse>("/api/auth/me", apiGet);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const ok = me?.authenticated === true;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    setMsg(null);
    if (newPassword.length < 8) {
      setErr("New password must be at least 8 characters.");
      return;
    }
    setBusy(true);
    try {
      await apiPatch("/api/auth/me/password", { current_password: currentPassword, new_password: newPassword });
      setMsg("Password updated. Use it on your next sign-in.");
      setCurrentPassword("");
      setNewPassword("");
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : "Could not update password");
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthPageShell
      title="Change password"
      subtitle="Signed-in accounts only. You need your current password to set a new one."
      footer={
        <>
          <Link to="/">Research</Link>
          <span className="auth-footer-sep" aria-hidden>
            ·
          </span>
          <Link to="/login">Sign in</Link>
        </>
      }
    >
      {!ok ? (
        <p className="auth-callout auth-callout--warn" role="status">
          <Link to="/login">Sign in</Link> first to change your password.
        </p>
      ) : (
        <form className="auth-form-stack" onSubmit={(e) => void onSubmit(e)} noValidate>
          <p className="connector-type-hint" style={{ marginBottom: 8 }}>
            Signed in as <strong>{me?.user?.email ?? "—"}</strong>
          </p>
          <label className="field auth-field">
            <span className="field-lbl">Current password</span>
            <div className="inp-wrap">
              <input
                className="the-input auth-field-input"
                type="password"
                autoComplete="current-password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                disabled={busy}
              />
            </div>
          </label>
          <label className="field auth-field">
            <span className="field-lbl">New password</span>
            <div className="inp-wrap">
              <input
                className="the-input auth-field-input"
                type="password"
                autoComplete="new-password"
                minLength={8}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                disabled={busy}
              />
            </div>
          </label>
          {err ? (
            <p className="auth-callout auth-callout--error" role="alert">
              {err}
            </p>
          ) : null}
          {msg ? (
            <p className="auth-callout" role="status">
              {msg}{" "}
              <button type="button" className="btn-secondary" style={{ marginLeft: 8 }} onClick={() => navigate("/")}>
                Back to Research
              </button>
            </p>
          ) : null}
          <div className="auth-actions">
            <button type="submit" className="btn-primary" disabled={busy || !currentPassword || newPassword.length < 8}>
              {busy ? "Saving…" : "Update password"}
            </button>
          </div>
        </form>
      )}
    </AuthPageShell>
  );
}
