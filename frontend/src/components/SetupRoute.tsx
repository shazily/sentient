import { useEffect, useReducer } from "react";
import { Link, Navigate } from "react-router-dom";
import useSWR from "swr";
import { apiGet, hasSetupCredential, hasUserAccessToken } from "../api";
import { Admin } from "../pages/Admin";
import { AuthPageShell } from "./AuthPageShell";
import { OperatorLoginPanel } from "./OperatorLoginPanel";

type Health = {
  admin_auth_required?: boolean;
  user_auth_enabled?: boolean;
  operator_login_enabled?: boolean;
  setup_auth_configured?: boolean;
  allow_open_setup?: boolean;
};

type MeResponse = {
  authenticated?: boolean;
  user?: { email?: string } | null;
};

export function SetupRoute() {
  const [, bump] = useReducer((x: number) => x + 1, 0);
  const { data: health, error: healthError } = useSWR<Health>("/api/health", apiGet, { refreshInterval: 60_000 });
  const adminReq = health?.admin_auth_required === true;
  const setupCredentialRequired = adminReq || health?.operator_login_enabled === true;
  const userAuth = health?.user_auth_enabled === true;
  const hasToken = hasUserAccessToken();
  const {
    data: me,
    error: meError,
    isLoading: meLoading,
  } = useSWR<MeResponse>(userAuth && hasToken ? "/api/auth/me" : null, apiGet, { revalidateOnFocus: true });

  useEffect(() => {
    if (!userAuth || !hasToken) return;
    if (meError) {
      localStorage.removeItem("sentient_access_token");
      bump();
      return;
    }
    if (!meLoading && me && me.authenticated === false) {
      localStorage.removeItem("sentient_access_token");
      bump();
    }
  }, [userAuth, hasToken, meError, meLoading, me]);

  const sessionValid = Boolean(me?.authenticated);
  const accountOrOwner = hasSetupCredential() || (userAuth && hasToken && sessionValid);
  const validatingUser = userAuth && hasToken && meLoading && !meError;

  if (health === undefined && !healthError) {
    return (
      <div className="mx-auto max-w-md px-4 py-16 text-center text-sm text-muted-foreground">
        Loading setup…
      </div>
    );
  }

  if (healthError) {
    return (
      <AuthPageShell
        title="Setup unavailable"
        subtitle="The app could not load server settings. Check that the API is running and that you are using the correct site URL."
        footer={
          <Link to="/" style={{ fontWeight: 500 }}>
            Back to Research
          </Link>
        }
      >
        <p className="auth-callout auth-callout--error" role="alert">
          {healthError instanceof Error ? healthError.message : "Could not reach /api/health."}
        </p>
      </AuthPageShell>
    );
  }

  const derivedConfigured = userAuth || adminReq || health?.operator_login_enabled === true;
  const setupAuthConfigured = health?.setup_auth_configured ?? derivedConfigured;
  const allowOpenSetup = health?.allow_open_setup === true;
  if (!setupAuthConfigured && !allowOpenSetup) {
    return (
      <AuthPageShell
        title="Setup is not available without authentication"
        subtitle="The API has no account sign-in, admin token, or operator login configured. Anonymous access to Setup is disabled by default."
        footer={
          <>
            <Link to="/" style={{ fontWeight: 500 }}>
              Back to Research
            </Link>
            <span className="auth-footer-sep" aria-hidden>
              ·
            </span>
            <Link to="/setup/login">Setup sign-in</Link>
          </>
        }
      >
        <p className="auth-callout auth-callout--warn" role="status">
          Enable at least one of: <code className="auth-code">USER_AUTH_ENABLED=1</code> (with a seeded or created user),{" "}
          <code className="auth-code">ADMIN_TOKEN</code>, or operator credentials (<code className="auth-code">OPERATOR_USERNAME</code> /{" "}
          <code className="auth-code">OPERATOR_PASSWORD</code>). See <code className="auth-code">.env.example</code> and docker-compose defaults.
        </p>
        <p className="connector-type-hint" style={{ marginTop: 12 }}>
          Local development only: set <code className="mono-pill">MVP_ALLOW_OPEN_SETUP=1</code> on the API to allow Setup without any of the above
          (insecure).
        </p>
      </AuthPageShell>
    );
  }

  if (validatingUser) {
    return (
      <AuthPageShell
        title="Setup"
        subtitle="Checking your session…"
        footer={
          <Link to="/" style={{ fontWeight: 500 }}>
            Back to Research
          </Link>
        }
      >
        <p className="auth-callout" role="status">
          Verifying sign-in…
        </p>
      </AuthPageShell>
    );
  }

  const needsAccountGate = userAuth && !accountOrOwner;
  const needsOperatorGate = !userAuth && setupCredentialRequired && !hasSetupCredential();

  if (needsAccountGate) {
    return <Navigate to="/setup/login" replace />;
  }

  if (needsOperatorGate) {
    return <OperatorLoginPanel onSuccess={() => bump()} />;
  }

  return <Admin />;
}
