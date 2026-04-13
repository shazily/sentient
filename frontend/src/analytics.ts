/** GA4 property — keep in sync with `index.html` gtag snippet. */
export const GA_MEASUREMENT_ID = "G-E4B08X1B22";

/** React Router navigations are client-side; send virtual page views to GA4. */
export function gaTrackPageView(pagePathWithSearch: string): void {
  const g = window.gtag;
  if (typeof g !== "function") return;
  g("config", GA_MEASUREMENT_ID, { page_path: pagePathWithSearch });
}
