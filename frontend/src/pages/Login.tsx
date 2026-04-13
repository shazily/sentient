import type { FormEvent } from "react";
import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import useSWR from "swr";
import { apiGet, apiPost, hasUserAccessToken } from "../api";
import { AuthPageShell } from "../components/AuthPageShell";

type AuthStatus = {
  user_auth_enabled?: boolean;
  public_registration_enabled?: boolean;
  access_requests_enabled?: boolean;
};

export function Login() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const nextRaw = searchParams.get("next")?.trim() || "";
  const nextPath = nextRaw.startsWith("/") ? nextRaw : "";
  const { data: st } = useSWR<AuthStatus>("/api/auth/status", apiGet);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const statusLoading = st === undefined;
  const enabled = st?.user_auth_enabled === true;
  const canRegister = Boolean(st?.user_auth_enabled && st?.public_registration_enabled);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    if (!enabled) {
      setErr("Sign-in is not enabled on this deployment.");
      return;
    }
    setBusy(true);
    try {
      const res = await apiPost<{ access_token?: string }>("/api/auth/login", { email: email.trim(), password });
      const tok = typeof res.access_token === "string" ? res.access_token : "";
      if (!tok) {
        setErr("Unexpected response from server.");
        return;
      }
      localStorage.setItem("sentient_access_token", tok);
      navigate(nextPath || "/");
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : "Login failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthPageShell
      title="Sign in"
      subtitle="Access your sources and saved sessions. This form is for your SENTIENT account only. Owner tools (shared models, sources, system) are under Setup in the header — that screen uses a separate operator password when your deployment configures one."
      footer={
        <>
          <Link to="/">Research</Link>
          <span className="auth-footer-sep" aria-hidden>
            ·
          </span>
          <Link to="/forgot-password">Forgot password?</Link>
          <span className="auth-footer-sep" aria-hidden>
            ·
          </span>
          <Link to="/setup/login">Setup sign-in</Link>
          {st?.access_requests_enabled && !hasUserAccessToken() ? (
            <>
              <span className="auth-footer-sep" aria-hidden>
                ·
              </span>
              <Link to="/request-access">Request access</Link>
            </>
          ) : null}
          {canRegister ? (
            <>
              <span className="auth-footer-sep" aria-hidden>
                ·
              </span>
              <Link to="/register">Create an account</Link>
            </>
          ) : null}
        </>
      }
    >
      {statusLoading ? (
        <p className="auth-callout" role="status">
          Checking sign-in availability…
        </p>
      ) : !enabled ? (
        <p className="auth-callout auth-callout--warn" role="status">
          User sign-in is turned off here. The operator can enable it with <code className="auth-code">USER_AUTH_ENABLED=1</code> on the API.
        </p>
      ) : (
        <form className="auth-form-stack" onSubmit={(e) => void onSubmit(e)} noValidate>
          <label className="field auth-field">
            <span className="field-lbl">Email</span>
            <div className="inp-wrap">
              <input
                className="the-input auth-field-input"
                type="email"
                autoComplete="email"
                inputMode="email"
                placeholder="you@organization.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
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
            <button type="submit" className="btn-primary" disabled={busy || !email.trim() || !password}>
              {busy ? "Signing in…" : "Sign in"}
            </button>
          </div>
        </form>
      )}
    </AuthPageShell>
  );
}
