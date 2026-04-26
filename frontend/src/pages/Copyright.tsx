import { Link } from "react-router-dom";

export function Copyright() {
  return (
    <div className="marketing-page">
      <p className="marketing-tagline">Legal</p>
      <h1>Copyright &amp; notices</h1>
      <p className="marketing-lead">
        This deployment of <strong>SENTIENT</strong> is a research-assistance platform. Unless otherwise agreed in writing, the
        branding, documentation text, interface copy, and custom application code remain the intellectual property of their
        respective owners.
      </p>
      <h2>Third-party providers and content rights</h2>
      <p>
        Integrations with LLM services, search/indexing services, public-data APIs, and external feeds are governed by each
        provider&apos;s own terms, licenses, and acceptable-use rules. If you connect any paid API, licensed dataset, subscription RSS
        feed, or other protected source, you represent that you have the legal right to access, process, and reuse that content.
      </p>
      <p>
        You are solely responsible for ensuring your use of connected sources complies with applicable copyright law, database
        rights, contract terms, paywall restrictions, and attribution requirements. The platform does not grant rights to third-party
        content and does not warrant that any connected source is lawful for your specific use case.
      </p>
      <h2>No warranty; AI and data limitations</h2>
      <p>
        Outputs may be incomplete, outdated, inaccurate, or generated with model hallucinations. Content from external sources may
        also contain errors or omissions. All materials are provided on an &quot;as is&quot; and &quot;as available&quot; basis, without warranties
        of accuracy, fitness for a particular purpose, non-infringement, or uninterrupted availability.
      </p>
      <p>
        SENTIENT does not provide legal, compliance, financial, medical, or other professional advice. You must independently
        validate facts, sources, and legal rights before relying on any output or publishing downstream work.
      </p>
      <h2>Trademarks</h2>
      <p>
        Other product names, logos, and marks may be trademarks of their owners. SENTIENT references them only to describe
        interoperability.
      </p>
      <h2>Acceptance of terms</h2>
      <p>
        By creating an account, signing in, or using this website, you agree to the terms stated on this page and in the{" "}
        <Link to="/privacy">Privacy</Link> notice, as updated from time to time.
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
