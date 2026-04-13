import { useEffect, useReducer, useRef } from "react";
import { Link, NavLink, Navigate, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { gaTrackPageView } from "./analytics";
import useSWR from "swr";
import { AppFooter } from "./components/AppFooter";
import { ResearchPromoBanner } from "./components/ResearchPromoBanner";
import { SetupRoute } from "./components/SetupRoute";
import { UserMenu } from "./components/UserMenu";
import { Connectors } from "./pages/Connectors";
import { ForgotPassword } from "./pages/ForgotPassword";
import { ChangePassword } from "./pages/ChangePassword";
import { Login } from "./pages/Login";
import { SetupLogin } from "./pages/SetupLogin";
import { Register } from "./pages/Register";
import { RequestAccess } from "./pages/RequestAccess";
import { Copyright } from "./pages/Copyright";
import { BlogArticle } from "./pages/BlogArticle";
import { BlogIndex } from "./pages/BlogIndex";
import { Features } from "./pages/Features";
import { Privacy } from "./pages/Privacy";
import { Research } from "./pages/Research";
import { apiGet } from "./api";

const showSetupEntry = import.meta.env.VITE_SHOW_SETUP_ENTRY !== "false";

type Health = {
  status?: string;
  active_provider?: string | null;
  active_model?: string | null;
  user_auth_enabled?: boolean;
  public_user_registration?: boolean;
  access_requests_enabled?: boolean;
  admin_private_network_enforced?: boolean;
};

type MeResponse = {
  authenticated?: boolean;
  user?: { email?: string; subscription_tier?: string; preferred_chat_model?: string | null } | null;
};

function readUserToken(): boolean {
  return Boolean(localStorage.getItem("sentient_access_token")?.trim());
}

export default function App() {
  const location = useLocation();
  const navigate = useNavigate();
  const gaSkipInitial = useRef(true);

  useEffect(() => {
    if (gaSkipInitial.current) {
      gaSkipInitial.current = false;
      return;
    }
    gaTrackPageView(`${location.pathname}${location.search}`);
  }, [location.pathname, location.search]);
  const [, bumpSession] = useReducer((n: number) => n + 1, 0);
  const { data: health } = useSWR<Health>("/api/health", apiGet, { refreshInterval: 60_000 });
  const path = location.pathname;
  const scrollMain = path !== "/";
  const tokenPresent = readUserToken();
  const healthReady = health !== undefined;
  const userAuthOn = health?.user_auth_enabled === true;
  const signedInCustomer = userAuthOn && tokenPresent;
  const showResearchPromoBanner =
    path === "/" && healthReady && health?.access_requests_enabled === true && !tokenPresent;
  const { data: me } = useSWR<MeResponse>(tokenPresent && userAuthOn ? "/api/auth/me" : null, apiGet, { refreshInterval: 120_000 });
  const sessionEmail = me?.authenticated && me?.user?.email ? me.user.email : null;
  const sessionTier = me?.authenticated && me?.user?.subscription_tier ? me.user.subscription_tier : null;

  function signOut() {
    localStorage.removeItem("sentient_access_token");
    bumpSession();
    navigate("/");
  }

  return (
    <div className="app-root">
      <header className="top-bar">
        <div className="logo">
          <div className="logo-dot" aria-hidden />
          <span className="logo-text">SENTIENT</span>
          <span className="logo-beta" title="Public beta">
            Beta
          </span>
        </div>
        <NavLink to="/" className={({ isActive }) => `nav-link${isActive ? " active" : ""}`}>
          Research
        </NavLink>
        <NavLink to="/features" className={({ isActive }) => `nav-link${isActive ? " active" : ""}`}>
          Features
        </NavLink>
        <NavLink to="/blog" className={({ isActive }) => `nav-link${isActive || path.startsWith("/blog/") ? " active" : ""}`}>
          Blog
        </NavLink>
        {healthReady && health?.access_requests_enabled && !tokenPresent ? (
          <NavLink to="/request-access" className={({ isActive }) => `nav-link${isActive ? " active" : ""}`}>
            Request access
          </NavLink>
        ) : null}
        <div className="bar-right">
          {healthReady && userAuthOn && !tokenPresent ? (
            <Link
              to="/login"
              className={`bar-auth-signin${path === "/login" || path === "/register" || path === "/forgot-password" ? " bar-auth-signin--active" : ""}`}
            >
              Sign in
            </Link>
          ) : null}
          {healthReady && userAuthOn && tokenPresent ? (
            <UserMenu email={sessionEmail} subscriptionTier={sessionTier} onSignOut={() => signOut()} />
          ) : null}
          {showSetupEntry && healthReady && signedInCustomer ? (
            <NavLink
              to="/setup"
              className={({ isActive }) =>
                `bar-setup-link${isActive || path.startsWith("/setup/") ? " bar-setup-link--active" : ""}`
              }
              title="Models, sources, and system tools for your account"
            >
              Setup
            </NavLink>
          ) : null}
        </div>
      </header>
      {showResearchPromoBanner ? <ResearchPromoBanner /> : null}
      <main className={scrollMain ? "route-main route-main--scroll" : "route-main"}>
        <Routes>
          <Route path="/" element={<Research />} />
          <Route path="/features" element={<Features />} />
          <Route path="/blog" element={<BlogIndex />} />
          <Route path="/blog/:slug" element={<BlogArticle />} />
          <Route path="/premium-signup" element={<Navigate to="/request-access" replace />} />
          <Route path="/privacy" element={<Privacy />} />
          <Route path="/copyright" element={<Copyright />} />
          <Route path="/login" element={<Login />} />
          <Route path="/register" element={<Register />} />
          <Route path="/request-access" element={<RequestAccess />} />
          <Route path="/forgot-password" element={<ForgotPassword />} />
          <Route path="/connectors" element={<Connectors />} />
          <Route path="/setup/login" element={<SetupLogin />} />
          <Route path="/setup" element={<SetupRoute />} />
          <Route path="/account/password" element={<ChangePassword />} />
          <Route path="/admin" element={<Navigate to="/setup" replace />} />
        </Routes>
      </main>
      <AppFooter
        showRequestAccess={Boolean(healthReady && health?.access_requests_enabled && !tokenPresent)}
      />
    </div>
  );
}
