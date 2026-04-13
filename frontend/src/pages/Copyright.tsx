import { Link } from "react-router-dom";

export function Copyright() {
  return (
    <div className="marketing-page">
      <p className="marketing-tagline">Legal</p>
      <h1>Copyright &amp; notices</h1>
      <p className="marketing-lead">
        This deployment of <strong>SENTIENT</strong> is provided for research and operational intelligence workflows. Unless
        otherwise agreed in writing, all branding, documentation text, and custom code shipped with this product remain the
        property of their respective authors.
      </p>
      <h2>Third-party services</h2>
      <p>
        Optional integrations (for example LLM providers, vector databases, or Google Forms forwarding for premium signup) are
        subject to those vendors&apos; terms. Links to Google policies appear on the official Google Forms pages when you open
        them directly.
      </p>
      <h2>Trademarks</h2>
      <p>
        Other product names, logos, and marks may be trademarks of their owners. SENTIENT references them only to describe
        interoperability.
      </p>
      <p style={{ marginTop: 24 }}>
        <Link to="/">Research</Link>
        {" · "}
        <Link to="/privacy">Privacy</Link>
        {" · "}
        <Link to="/features">Features</Link>
      </p>
    </div>
  );
}
