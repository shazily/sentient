import { Link } from "react-router-dom";
import { AuthPageShell } from "../components/AuthPageShell";

/** Placeholder until email-based reset is implemented (SMTP / provider integration). */
export function ForgotPassword() {
  return (
    <AuthPageShell
      title="Reset password"
      subtitle="Email-based reset is not wired yet. If you are already signed in, you can change your password from the account menu (Change password). Otherwise ask your operator to reset your account."
      footer={
        <>
          <Link to="/login">Back to sign in</Link>
          <span className="auth-footer-sep" aria-hidden>
            ·
          </span>
          <Link to="/">Research</Link>
        </>
      }
    >
      <p className="auth-callout auth-callout--warn" role="status">
        Signed in? Use <Link to="/account/password">Change password</Link>. Operators can also rotate credentials via env seeding or
        database updates — see <code className="auth-code">.env.example</code> (<code className="auth-code">MVP_SEED_ADMIN_*</code>).
      </p>
    </AuthPageShell>
  );
}
