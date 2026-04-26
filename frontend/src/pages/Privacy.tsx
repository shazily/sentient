import { Link } from "react-router-dom";

export function Privacy() {
  return (
    <div className="marketing-page">
      <p className="marketing-tagline">Privacy</p>
      <h1>How we handle information</h1>
      <p className="marketing-lead">
        This page summarizes how this public website handles account, usage, and content data. Additional organization-specific
        policies may apply where required by law or contract.
      </p>
      <h2>Account and profile data</h2>
      <p>
        When you register, request access, or update your profile, we process the information you submit (for example email,
        username, names, organization, and request context) to provide access control, account administration, and user support.
      </p>
      <h2>Research &amp; sessions</h2>
      <p>
        Questions, retrieved records, model/provider metadata, and related diagnostics may be stored to support session continuity,
        security monitoring, abuse prevention, and service reliability.
      </p>
      <h2>External services and data transfers</h2>
      <p>
        If you enable external LLM providers or external data providers, relevant request/response data may be transmitted to those
        services as required to fulfill your request. Those providers operate under their own privacy policies and terms, and you are
        responsible for evaluating their legal suitability for your use case.
      </p>
      <h2>Public/open data and user responsibility</h2>
      <p>
        This platform can process public and open-web content, but availability of public access does not automatically grant reuse
        rights. When you add external APIs, paid feeds, or third-party datasets, you are solely responsible for complying with
        applicable copyright, licensing, data-protection, and contractual obligations.
      </p>
      <h2>Cookies &amp; local storage</h2>
      <p>
        The app may store session tokens (user or operator) and UI preferences in the browser. Clearing site data signs you out
        of those sessions.
      </p>
      <h2>Legal basis and consent by use</h2>
      <p>
        By creating an account, signing in, or continuing to use this website, you acknowledge and accept the terms described in this{" "}
        <strong>Privacy</strong> notice and the <Link to="/copyright">Copyright &amp; notices</Link> page.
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
