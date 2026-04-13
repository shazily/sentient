import { useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router-dom";

type Props = {
  email: string | null;
  subscriptionTier?: string | null;
  onSignOut: () => void;
};

function initialsFromEmail(email: string): string {
  const local = email.split("@")[0] || "";
  const parts = local.split(/[._\-+]/).filter(Boolean);
  if (parts.length >= 2 && parts[0] && parts[1]) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }
  const t = local.replace(/[^a-zA-Z0-9]/g, "");
  return (t.slice(0, 2) || "?").toUpperCase();
}

function UserGlyph() {
  return (
    <svg className="user-menu-glyph" width="16" height="16" viewBox="0 0 24 24" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.75">
      <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
      <circle cx="12" cy="7" r="4" />
    </svg>
  );
}

export function UserMenu({ email, subscriptionTier, onSignOut }: Props) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const triggerId = useId();

  useEffect(() => {
    if (!open) return;
    function onDoc(e: MouseEvent) {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const avatarLabel = email ? initialsFromEmail(email) : null;

  return (
    <div className="user-menu" ref={wrapRef}>
      <button
        type="button"
        id={triggerId}
        className={`user-menu-trigger${open ? " user-menu-trigger--open" : ""}`}
        aria-expanded={open}
        aria-haspopup="true"
        aria-controls={menuId}
        title={email || "Account"}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="user-menu-avatar" aria-hidden>
          {avatarLabel ?? <UserGlyph />}
        </span>
      </button>
      {open ? (
        <div id={menuId} role="menu" aria-labelledby={triggerId} className="user-menu-panel">
          <div className="user-menu-head">
            <div className="user-menu-email">{email || "Loading profile…"}</div>
            {subscriptionTier ? <div className="user-menu-tier">{subscriptionTier}</div> : null}
          </div>
          <div className="user-menu-sep" role="separator" />
          <Link role="menuitem" className="user-menu-item" to="/account/password" onClick={() => setOpen(false)}>
            Change password
          </Link>
          <button
            type="button"
            role="menuitem"
            className="user-menu-item user-menu-item--danger"
            onClick={() => {
              setOpen(false);
              onSignOut();
            }}
          >
            Sign out
          </button>
        </div>
      ) : null}
    </div>
  );
}
