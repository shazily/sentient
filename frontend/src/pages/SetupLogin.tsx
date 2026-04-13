import type { FormEvent } from "react";
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import useSWR from "swr";
import { apiGet, apiPost } from "../api";
import { AuthPageShell } from "../components/AuthPageShell";
import { OperatorLoginPanel } from "../components/OperatorLoginPanel";

type AuthStatus = {
  user_auth_enabled?: boolean;
};

type Health = {
  user_auth_enabled?: boolean;
  operator_login_enabled?: boolean;
};

export function SetupLogin() {
  const navigate = useNavigate();
  const { data: st } = useSWR<AuthStatus>("/api/auth/status", apiGet);
  const { data: health } = useSWR<Health>("/api/health", apiGet, { refreshInterval: 60_000 });
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const statusLoading = st === undefined;
  const enabled = st?.user_auth_enabled === true;
  const operatorReq = health?.operator_login_enabled === true;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    if (!enabled) {
      setErr("User sign-in is not enabled on this deployment.");
      return;
    }
    setBusy(true);
    try {
      const res = await apiPost<{ access_token?: string }>("/api/auth/login", { email: identifier.trim(), password });
      const tok = typeof res.access_token === "string" ? res.access_token : "";
      if (!tok) {
        setErr("Unexpected response from server.");
        return;
      }
      localStorage.setItem("sentient_access_token", tok);
      navigate("/setup", { replace: true });
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : "Login failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthPageShell
      title="Sign in for Setup"
      subtitle="Use your SENTIENT account. If the server was bootstrapped with a seed admin, try username admin (same as admin@mvp.local when the default domain is in use). Operator / legacy token unlock is below when configured."
      footer={
        <>
          <Link to="/" style={{ fontWeight: 500 }}>
            Research
          </Link>
          <span className="auth-footer-sep" aria-hidden>
            ·
          </span>
          <Link to="/login">General sign-in</Link>
          <span className="auth-footer-sep" aria-hidden>
            ·
          </span>
          <Link to="/setup">Setup home</Link>
        </>
      }
    >
      {statusLoading ? (
        <p className="auth-callout" role="status">
          Checking sign-in availability…
        </p>
      ) : !enabled ? (
        <p className="auth-callout auth-callout--warn" role="status">
          User accounts are off. Enable <code className="auth-code">USER_AUTH_ENABLED=1</code> on the API to show the account form
          here. You can still use operator or legacy admin access from this page when the server enables it.
        </p>
      ) : (
        <form className="auth-form-stack" onSubmit={(e) => void onSubmit(e)} noValidate>
          <label className="field auth-field">
            <span className="field-lbl">Email or username</span>
            <div className="inp-wrap">
              <input
                className="the-input auth-field-input"
                type="text"
                autoComplete="username"
                placeholder="admin or you@organization.com"
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                disabled={busy}
              />
            </div>
          </label>
          <label className="field auth-field">
            <span className="field-lbl">Password</span>
            <div className="inp-wrap">
              <input
                className="the-input auth-field-input"
                type="password"
                autoComplete="current-password"
                placeholder="••••••••"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={busy}
              />
            </div>
          </label>
          {err ? (
            <p className="auth-callout auth-callout--error" role="alert">
              {err}
            </p>
          ) : null}
          <div className="auth-actions">
            <button type="submit" className="btn-primary" disabled={busy || !identifier.trim() || !password}>
              {busy ? "Signing in…" : "Continue to Setup"}
            </button>
          </div>
        </form>
      )}
      {operatorReq ? (
        <>
          <p className="connector-type-hint" style={{ marginTop: 24, marginBottom: 12 }}>
            <strong>Operator</strong> (owner session — separate from the account above):
          </p>
          <OperatorLoginPanel embedded onSuccess={() => navigate("/setup", { replace: true })} />
        </>
      ) : null}
    </AuthPageShell>
  );
}
