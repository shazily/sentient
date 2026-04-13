import { Link } from "react-router-dom";

export function Privacy() {
  return (
    <div className="marketing-page">
      <p className="marketing-tagline">Privacy</p>
      <h1>How we handle information</h1>
      <p className="marketing-lead">
        This page summarizes what the SENTIENT MVP typically stores when you use the public marketing flows. Your organization may
        extend this with company-specific policies.
      </p>
      <h2>Request access</h2>
      <p>
        When you submit the <strong>Request access</strong> form, your answers are stored on this deployment so the team can review
        your application. Depending on server configuration, a copy may also be sent to an external intake system your operator
        controls.
      </p>
      <h2>Research &amp; sessions</h2>
      <p>
        Questions, retrieved signals, and model metadata are stored for continuity of your research session. Treat deployments
        like production systems: restrict network access, rotate secrets, and snapshot databases according to your compliance
        program.
      </p>
      <h2>Cookies &amp; local storage</h2>
      <p>
        The app may store session tokens (user or operator) and UI preferences in the browser. Clearing site data signs you out
        of those sessions.
      </p>
      <p style={{ marginTop: 24 }}>
        <Link to="/copyright">Copyright</Link>
        {" · "}
        <Link to="/features">Features</Link>
        {" · "}
        <Link to="/">Research</Link>
      </p>
    </div>
  );
}
