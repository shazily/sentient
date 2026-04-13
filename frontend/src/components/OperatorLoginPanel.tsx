import type { FormEvent } from "react";
import { useState } from "react";
import { Link } from "react-router-dom";
import useSWR from "swr";
import { apiGet, apiPost } from "../api";
import { AuthPageShell } from "./AuthPageShell";

type AuthStatus = { operator_login_enabled?: boolean };

type Props = {
  onSuccess: () => void;
  /** When true, render only the forms (no outer AuthPageShell) — use inside SetupRoute’s shell. */
  embedded?: boolean;
};

export function OperatorLoginPanel({ onSuccess, embedded }: Props) {
  const { data: st } = useSWR<AuthStatus>("/api/auth/status", apiGet);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [legacyToken, setLegacyToken] = useState(localStorage.getItem("sentient_admin_token") || "");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const opEnabled = st?.operator_login_enabled === true;

  async function onSubmitOp(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    setBusy(true);
    try {
      const res = await apiPost<{ operator_token?: string }>("/api/auth/operator-login", {
        username: username.trim(),
        password,
      });
      const tok = typeof res.operator_token === "string" ? res.operator_token : "";
      if (!tok) {
        setErr("Unexpected response from server.");
        return;
      }
      localStorage.setItem("sentient_operator_token", tok);
      onSuccess();
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : "Login failed");
    } finally {
      setBusy(false);
    }
  }

  function saveLegacyToken() {
    setErr(null);
    const t = legacyToken.trim();
    if (!t) {
      setErr("Paste the server secret first.");
      return;
    }
    localStorage.setItem("sentient_admin_token", t);
    onSuccess();
  }

  const body = (
    <>
      {st === undefined ? (
        <p className="auth-callout" role="status">
          Loading…
        </p>
      ) : (
        <div className="auth-form-stack">
          {opEnabled ? (
            <form className="auth-form-stack" onSubmit={(e) => void onSubmitOp(e)} noValidate>
              <label className="field auth-field">
                <span className="field-lbl">Operator username</span>
                <div className="inp-wrap">
                  <input
                    className="the-input auth-field-input"
                    autoComplete="username"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    disabled={busy}
                  />
                </div>
              </label>
              <label className="field auth-field">
                <span className="field-lbl">Operator password</span>
                <div className="inp-wrap">
                  <input
                    className="the-input auth-field-input"
                    type="password"
                    autoComplete="current-password"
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
                <button type="submit" className="btn-primary" disabled={busy || !username.trim() || !password}>
                  {busy ? "Signing in…" : "Unlock setup"}
                </button>
              </div>
            </form>
          ) : (
            <p className="auth-callout auth-callout--warn" role="status">
              Operator username/password login is not configured. Set <code className="auth-code">OPERATOR_USERNAME</code> and{" "}
              <code className="auth-code">OPERATOR_PASSWORD</code> (or <code className="auth-code">OPERATOR_PASSWORD_HASH</code>) on
              the API, or use the legacy token below if the server uses <code className="auth-code">ADMIN_TOKEN</code>.
            </p>
          )}

          <div className="auth-card-footer" style={{ marginTop: 8, paddingTop: 16, borderTop: "1px solid var(--b1)" }}>
            <p className="field-lbl" style={{ marginBottom: 8 }}>
              Legacy browser token
            </p>
            <p className="connector-type-hint" style={{ marginBottom: 10 }}>
              If the server expects <code className="mono-pill">ADMIN_TOKEN</code>, paste the same value here (stored only in this
              browser).
            </p>
            <div className="inp-wrap" style={{ marginBottom: 10 }}>
              <input
                className="the-input auth-field-input"
                type="password"
                placeholder="ADMIN_TOKEN value"
                value={legacyToken}
                onChange={(e) => setLegacyToken(e.target.value)}
              />
            </div>
            {err && !opEnabled ? (
              <p className="auth-callout auth-callout--error" role="alert" style={{ marginBottom: 10 }}>
                {err}
              </p>
            ) : null}
            <button type="button" className="btn-secondary" onClick={() => saveLegacyToken()}>
              Save token & continue
            </button>
          </div>
        </div>
      )}
    </>
  );

  if (embedded) {
    return body;
  }

  return (
    <AuthPageShell
      title="Setup"
      subtitle="Owner-only area for models, shared sources, and system tools. Customers use Research after signing in — they do not use this screen."
      footer={
        <>
          <Link to="/" style={{ fontWeight: 500 }}>
            Back to Research
          </Link>
          <span className="auth-footer-sep" aria-hidden>
            ·
          </span>
          <Link to="/setup/login">Customer account sign-in (Setup)</Link>
          <span className="auth-footer-sep" aria-hidden>
            ·
          </span>
          <p className="auth-footer-hint">This page is operator / owner access for Setup — not the same as your email account.</p>
        </>
      }
    >
      {body}
    </AuthPageShell>
  );
}
