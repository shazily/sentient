import { Link, NavLink } from "react-router-dom";

/**
 * Shared blog chrome: brand + primary nav (functionally similar to DataGen blog header).
 */
export function BlogChrome() {
  return (
    <header className="blog-chrome" role="banner">
      <div className="blog-chrome-inner">
        <Link to="/blog" className="blog-chrome-brand">
          SENTIENT <span className="blog-chrome-brand-sub">Blog</span>
        </Link>
        <nav className="blog-chrome-nav" aria-label="Blog sections">
          <NavLink to="/blog" end className={({ isActive }) => `blog-chrome-link${isActive ? " blog-chrome-link--active" : ""}`}>
            All posts
          </NavLink>
          <Link to="/" className="blog-chrome-link">
            Research
          </Link>
          <Link to="/features" className="blog-chrome-link">
            Features
          </Link>
          <Link to="/request-access" className="blog-chrome-link">
            Request access
          </Link>
        </nav>
      </div>
    </header>
  );
}
