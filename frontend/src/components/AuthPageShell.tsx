import type { ReactNode } from "react";
import { Link } from "react-router-dom";

type Props = {
  title: string;
  subtitle: string;
  children: ReactNode;
  footer?: ReactNode;
  /** Extra class on the outer page wrapper (e.g. `auth-page--access`). */
  pageClassName?: string;
  /** Extra class on the card (e.g. width modifiers). */
  cardClassName?: string;
  /** Small label above the title; default `Account`. */
  eyebrow?: string;
};

export function AuthPageShell({ title, subtitle, children, footer, pageClassName, cardClassName, eyebrow }: Props) {
  const pageCls = ["auth-page", pageClassName].filter(Boolean).join(" ");
  const cardCls = ["auth-card", cardClassName].filter(Boolean).join(" ");
  return (
    <div className={pageCls} data-sentient-auth-shell="v2">
      <div className={cardCls}>
        <Link to="/" className="auth-brand">
          <span className="auth-brand-dot" aria-hidden />
          <span className="auth-brand-name">SENTIENT</span>
        </Link>
        <div className="auth-card-head">
          <p className="auth-eyebrow">{eyebrow ?? "Account"}</p>
          <h1 className="auth-card-title">{title}</h1>
          <p className="auth-card-sub">{subtitle}</p>
        </div>
        {children}
        {footer ? <div className="auth-card-footer">{footer}</div> : null}
      </div>
    </div>
  );
}
