import type { FormEvent } from "react";
import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import useSWR from "swr";
import { apiGet, apiPost } from "../api";
import { AuthPageShell } from "../components/AuthPageShell";

type AuthStatus = {
  user_auth_enabled?: boolean;
  public_registration_enabled?: boolean;
  access_requests_enabled?: boolean;
};

type InviteInfo = { valid?: boolean; email?: string | null };

export function Register() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const inviteToken = (searchParams.get("invite") || "").trim();

  const { data: st } = useSWR<AuthStatus>("/api/auth/status", apiGet);
  const { data: invInfo } = useSWR<InviteInfo>(
    inviteToken ? `/api/auth/invite-info?token=${encodeURIComponent(inviteToken)}` : null,
    apiGet,
  );

  const [email, setEmail] = useState("");
  const [username, setUsername] = useState("");
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [organization, setOrganization] = useState("");
  const [password, setPassword] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const statusLoading = st === undefined;
  const openPublic = Boolean(st?.user_auth_enabled && st?.public_registration_enabled);
  const authOff = Boolean(st && !st.user_auth_enabled);
  const regClosed = Boolean(st?.user_auth_enabled && !st?.public_registration_enabled);
  const inviteReady = Boolean(inviteToken && invInfo?.valid === true);
  const inviteInvalid = Boolean(inviteToken && invInfo && invInfo.valid === false);

  async function onSubmitPublic(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    if (!openPublic) {
      setErr("Registration is not open on this deployment.");
      return;
    }
    if (password.length < 8) {
      setErr("Password must be at least 8 characters.");
      return;
    }
    setBusy(true);
    try {
      const res = await apiPost<{ access_token?: string }>("/api/auth/register", {
        email: email.trim(),
        username: username.trim(),
        first_name: firstName.trim(),
        last_name: lastName.trim(),
        organization: organization.trim(),
        password,
      });
      const tok = typeof res.access_token === "string" ? res.access_token : "";
      if (!tok) {
        setErr("Unexpected response from server.");
        return;
      }
      localStorage.setItem("sentient_access_token", tok);
      navigate("/");
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : "Registration failed");
    } finally {
      setBusy(false);
    }
  }

  async function onSubmitInvite(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    if (!inviteToken) return;
    if (password.length < 8) {
      setErr("Password must be at least 8 characters.");
      return;
    }
    setBusy(true);
    try {
      const res = await apiPost<{ access_token?: string }>("/api/auth/register-invite", {
        token: inviteToken,
        username: username.trim(),
        first_name: firstName.trim(),
        last_name: lastName.trim(),
        organization: organization.trim(),
        password,
      });
      const tok = typeof res.access_token === "string" ? res.access_token : "";
      if (!tok) {
        setErr("Unexpected response from server.");
        return;
      }
      localStorage.setItem("sentient_access_token", tok);
      navigate("/");
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : "Could not complete invite");
    } finally {
      setBusy(false);
    }
  }

  const inviteEmail = invInfo?.email || "";

  return (
    <AuthPageShell
      title={inviteToken ? "Complete your invite" : "Create account"}
      subtitle={
        inviteToken
          ? "Choose a password for your account. The link is single-use and expires."
          : "Free tier includes RSS connectors up to the server limit. Other connector types are assigned by your operator when your tier is upgraded."
      }
      footer={
        <>
          <Link to="/login">Already have an account?</Link>
          <span className="auth-footer-sep" aria-hidden>
            ·
          </span>
          <Link to="/forgot-password">Forgot password?</Link>
          {st?.access_requests_enabled ? (
            <>
              <span className="auth-footer-sep" aria-hidden>
                ·
              </span>
              <Link to="/request-access">Request access</Link>
            </>
          ) : null}
          <span className="auth-footer-sep" aria-hidden>
            ·
          </span>
          <Link to="/">Research</Link>
        </>
      }
    >
      {statusLoading ? (
        <p className="auth-callout" role="status">
          Checking registration…
        </p>
      ) : authOff ? (
        <p className="auth-callout auth-callout--warn" role="status">
          User accounts are disabled (<code className="auth-code">USER_AUTH_ENABLED</code>).
        </p>
      ) : inviteToken ? (
        invInfo === undefined ? (
          <p className="auth-callout" role="status">
            Checking invite…
          </p>
        ) : inviteInvalid ? (
          <p className="auth-callout auth-callout--error" role="alert">
            This invite link is invalid or has expired. Ask the operator for a new link, or{" "}
            {st?.access_requests_enabled ? <Link to="/request-access">request access</Link> : <span>contact support</span>}.
          </p>
        ) : (
          <form className="auth-form-stack" onSubmit={(e) => void onSubmitInvite(e)} noValidate>
            <label className="field auth-field">
              <span className="field-lbl">Email</span>
              <div className="inp-wrap">
                <input className="the-input auth-field-input" readOnly value={inviteEmail} />
              </div>
            </label>
            <label className="field auth-field">
              <span className="field-lbl">Username</span>
              <div className="inp-wrap">
                <input
                  className="the-input auth-field-input"
                  autoComplete="username"
                  placeholder="your.username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  disabled={busy}
                />
              </div>
            </label>
            <div className="premium-form-row2">
              <label className="field auth-field">
                <span className="field-lbl">First name</span>
                <div className="inp-wrap">
                  <input
                    className="the-input auth-field-input"
                    autoComplete="given-name"
                    value={firstName}
                    onChange={(e) => setFirstName(e.target.value)}
                    disabled={busy}
                  />
                </div>
              </label>
              <label className="field auth-field">
                <span className="field-lbl">Last name</span>
                <div className="inp-wrap">
                  <input
                    className="the-input auth-field-input"
                    autoComplete="family-name"
                    value={lastName}
                    onChange={(e) => setLastName(e.target.value)}
                    disabled={busy}
                  />
                </div>
              </label>
            </div>
            <label className="field auth-field">
              <span className="field-lbl">Organization (optional)</span>
              <div className="inp-wrap">
                <input
                  className="the-input auth-field-input"
                  autoComplete="organization"
                  value={organization}
                  onChange={(e) => setOrganization(e.target.value)}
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
                  autoComplete="new-password"
                  placeholder="At least 8 characters"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  disabled={busy}
                />
              </div>
            </label>
            <p className="auth-meter" aria-live="polite">
              <span className="auth-meter-track">
                <span
                  className={`auth-meter-fill${password.length >= 8 ? " auth-meter-fill--ok" : ""}`}
                  style={{ width: `${Math.min(100, (password.length / 8) * 100)}%` }}
                />
              </span>
              <span className="auth-meter-label">{password.length >= 8 ? "Meets minimum length" : `${Math.min(password.length, 8)} / 8 characters`}</span>
            </p>
            {err ? (
              <p className="auth-callout auth-callout--error" role="alert">
                {err}
              </p>
            ) : null}
            <div className="auth-actions">
              <button
                type="submit"
                className="btn-primary"
                disabled={busy || !username.trim() || !firstName.trim() || !lastName.trim() || password.length < 8}
              >
                {busy ? "Creating account…" : "Activate account"}
              </button>
            </div>
          </form>
        )
      ) : openPublic ? (
        <form className="auth-form-stack" onSubmit={(e) => void onSubmitPublic(e)} noValidate>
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
            <span className="field-lbl">Username</span>
            <div className="inp-wrap">
              <input
                className="the-input auth-field-input"
                autoComplete="username"
                placeholder="your.username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                disabled={busy}
              />
            </div>
          </label>
          <div className="premium-form-row2">
            <label className="field auth-field">
              <span className="field-lbl">First name</span>
              <div className="inp-wrap">
                <input
                  className="the-input auth-field-input"
                  autoComplete="given-name"
                  value={firstName}
                  onChange={(e) => setFirstName(e.target.value)}
                  disabled={busy}
                />
              </div>
            </label>
            <label className="field auth-field">
              <span className="field-lbl">Last name</span>
              <div className="inp-wrap">
                <input
                  className="the-input auth-field-input"
                  autoComplete="family-name"
                  value={lastName}
                  onChange={(e) => setLastName(e.target.value)}
                  disabled={busy}
                />
              </div>
            </label>
          </div>
          <label className="field auth-field">
            <span className="field-lbl">Organization (optional)</span>
            <div className="inp-wrap">
              <input
                className="the-input auth-field-input"
                autoComplete="organization"
                value={organization}
                onChange={(e) => setOrganization(e.target.value)}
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
                autoComplete="new-password"
                placeholder="At least 8 characters"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={busy}
              />
            </div>
          </label>
          <p className="auth-meter" aria-live="polite">
            <span className="auth-meter-track">
              <span
                className={`auth-meter-fill${password.length >= 8 ? " auth-meter-fill--ok" : ""}`}
                style={{ width: `${Math.min(100, (password.length / 8) * 100)}%` }}
              />
            </span>
            <span className="auth-meter-label">{password.length >= 8 ? "Meets minimum length" : `${Math.min(password.length, 8)} / 8 characters`}</span>
          </p>
          {err ? (
            <p className="auth-callout auth-callout--error" role="alert">
              {err}
            </p>
          ) : null}
          <div className="auth-actions">
            <button
              type="submit"
              className="btn-primary"
              disabled={busy || !email.trim() || !username.trim() || !firstName.trim() || !lastName.trim() || password.length < 8}
            >
              {busy ? "Creating account…" : "Create account"}
            </button>
          </div>
        </form>
      ) : regClosed ? (
        st?.access_requests_enabled ? (
          <div className="auth-form-stack">
            <p className="auth-callout auth-callout--warn" role="status">
              Public self-registration is closed. Ask the owner for access — they will send you a private link when they approve your
              request.
            </p>
            <div className="auth-actions">
              <Link to="/request-access" className="btn-primary" style={{ textAlign: "center", textDecoration: "none" }}>
                Request access
              </Link>
            </div>
          </div>
        ) : (
          <p className="auth-callout auth-callout--warn" role="status">
            Public registration is closed (<code className="auth-code">PUBLIC_USER_REGISTRATION</code>). Ask your operator for an
            account.
          </p>
        )
      ) : null}
    </AuthPageShell>
  );
}
