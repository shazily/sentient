import type { FormEvent } from "react";
import { useState } from "react";
import { Link } from "react-router-dom";
import useSWR from "swr";
import { apiGet, apiPost } from "../api";
import { AuthPageShell } from "../components/AuthPageShell";

const USE_CASES = ["Research", "For Work", "Just Curious", "I'm a student"] as const;
type UseCase = (typeof USE_CASES)[number];

type AuthStatus = {
  user_auth_enabled?: boolean;
  public_registration_enabled?: boolean;
  access_requests_enabled?: boolean;
};

export function RequestAccess() {
  const { data: st } = useSWR<AuthStatus>("/api/auth/status", apiGet);
  const [email, setEmail] = useState("");
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [organization, setOrganization] = useState("");
  const [hearAbout, setHearAbout] = useState("");
  const [useCase, setUseCase] = useState<UseCase>("Research");
  const [message, setMessage] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  const loading = st === undefined;
  const enabled = st?.access_requests_enabled === true;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    if (!enabled) return;
    setBusy(true);
    try {
      await apiPost("/api/auth/access-request", {
        email: email.trim(),
        first_name: firstName.trim(),
        last_name: lastName.trim(),
        organization: organization.trim(),
        hear_about_us: hearAbout.trim(),
        use_case: useCase,
        message: message.trim(),
      });
      setDone(true);
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : "Request failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthPageShell
      pageClassName="auth-page--access"
      eyebrow="Access request"
      title="Request access"
      subtitle="Invitation-only workspace. Share a few details below; if you’re approved, we’ll email you a private link to create your account."
      footer={
        <>
          <Link to="/login">Already invited? Sign in</Link>
          <span className="auth-footer-sep" aria-hidden>
            ·
          </span>
          <Link to="/">Research</Link>
        </>
      }
    >
      {loading ? (
        <p className="auth-callout" role="status">
          Loading…
        </p>
      ) : !st?.user_auth_enabled ? (
        <p className="auth-callout auth-callout--warn" role="status">
          User accounts are not enabled on this deployment.
        </p>
      ) : st?.public_registration_enabled ? (
        <p className="auth-callout" role="status">
          Open registration is enabled — you can <Link to="/register">create an account directly</Link> instead.
        </p>
      ) : done ? (
        <p className="auth-callout auth-callout--success" role="status">
          Thanks — we received your request. If it’s approved, we’ll email you at the address you provided with a link to finish signing
          up.
        </p>
      ) : (
        <form
          className="auth-access-request-form auth-form-stack premium-form-grid--legible"
          onSubmit={(e) => void onSubmit(e)}
          noValidate
        >
          <div className="auth-form-section" role="group" aria-labelledby="access-section-contact">
            <h2 className="auth-form-section-title" id="access-section-contact">
              Contact
            </h2>
            <label className="field auth-field">
              <span className="field-lbl">
                Work email <span className="field-req" aria-hidden="true">*</span>
              </span>
              <div className="inp-wrap">
                <input
                  className="the-input auth-field-input"
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  disabled={busy}
                  placeholder="you@company.com"
                />
              </div>
            </label>
            <div className="premium-form-row2">
              <label className="field auth-field">
                <span className="field-lbl">
                  First name <span className="field-req" aria-hidden="true">*</span>
                </span>
                <div className="inp-wrap">
                  <input
                    className="the-input auth-field-input"
                    autoComplete="given-name"
                    required
                    value={firstName}
                    onChange={(e) => setFirstName(e.target.value)}
                    disabled={busy}
                    placeholder="Given name"
                  />
                </div>
              </label>
              <label className="field auth-field">
                <span className="field-lbl">
                  Last name <span className="field-req" aria-hidden="true">*</span>
                </span>
                <div className="inp-wrap">
                  <input
                    className="the-input auth-field-input"
                    autoComplete="family-name"
                    required
                    value={lastName}
                    onChange={(e) => setLastName(e.target.value)}
                    disabled={busy}
                    placeholder="Family name"
                  />
                </div>
              </label>
            </div>
          </div>

          <div className="auth-form-section" role="group" aria-labelledby="access-section-org">
            <h2 className="auth-form-section-title" id="access-section-org">
              Organization & context
            </h2>
            <label className="field auth-field">
              <span className="field-lbl">
                Organization <span className="field-req" aria-hidden="true">*</span>
              </span>
              <div className="inp-wrap">
                <input
                  className="the-input auth-field-input"
                  autoComplete="organization"
                  required
                  value={organization}
                  onChange={(e) => setOrganization(e.target.value)}
                  disabled={busy}
                  placeholder="Company or institution"
                />
              </div>
            </label>
            <label className="field auth-field">
              <span className="field-lbl">How did you hear about us?</span>
              <div className="inp-wrap">
                <input
                  className="the-input auth-field-input"
                  value={hearAbout}
                  onChange={(e) => setHearAbout(e.target.value)}
                  disabled={busy}
                  placeholder="e.g. colleague, LinkedIn, event"
                />
              </div>
            </label>
            <label className="field auth-field">
              <span className="field-lbl">
                Primary use <span className="field-req" aria-hidden="true">*</span>
              </span>
              <span className="auth-field-hint">What best describes how you plan to use SENTIENT?</span>
              <div className="inp-wrap premium-select-wrap">
                <select
                  className="premium-form-select"
                  value={useCase}
                  onChange={(e) => setUseCase(e.target.value as UseCase)}
                  disabled={busy}
                >
                  {USE_CASES.map((u) => (
                    <option key={u} value={u}>
                      {u}
                    </option>
                  ))}
                </select>
              </div>
            </label>
          </div>

          <div className="auth-form-section" role="group" aria-labelledby="access-section-note">
            <h2 className="auth-form-section-title" id="access-section-note">
              Optional note
            </h2>
            <label className="field auth-field">
              <span className="field-lbl">Anything else we should know?</span>
              <div className="inp-wrap">
                <textarea
                  className="the-input auth-field-input auth-field-textarea"
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  disabled={busy}
                  placeholder="A few sentences is enough."
                  rows={4}
                />
              </div>
            </label>
          </div>
          {err ? (
            <p className="auth-callout auth-callout--error" role="alert">
              {err}
            </p>
          ) : null}
          <div className="auth-actions">
            <button
              type="submit"
              className="btn-primary"
              disabled={
                busy || !email.trim() || !firstName.trim() || !lastName.trim() || !organization.trim()
              }
            >
              {busy ? "Sending…" : "Submit request"}
            </button>
          </div>
        </form>
      )}
    </AuthPageShell>
  );
}
