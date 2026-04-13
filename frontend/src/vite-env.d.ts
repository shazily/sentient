/// <reference types="vite/client" />

declare const __SENTIENT_UI_BUILD__: string;
declare const __SENTIENT_APP_VERSION__: string;

interface ImportMetaEnv {
  readonly VITE_APP_VERSION?: string;
  /** Optional footer line (plain text), e.g. attribution for your deployment. */
  readonly VITE_SITE_CREDIT?: string;
  readonly VITE_LINKEDIN_URL?: string;
  /** GitHub `owner/repo` for Utterances (blog comments). Issues must be enabled on the repo. */
  readonly VITE_UTTERANCES_REPO?: string;
  /** Byline on blog article pages (optional). */
  readonly VITE_BLOG_AUTHOR_NAME?: string;
}

interface Window {
  dataLayer?: unknown[];
  gtag?: (...args: unknown[]) => void;
}
