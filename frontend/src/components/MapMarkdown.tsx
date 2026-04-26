import type { Components } from "react-markdown";
import ReactMarkdown from "react-markdown";

type MapMarkdownProps = {
  content: string;
  className?: string;
  /** Tighter typography when nested (e.g. list items) */
  compact?: boolean;
};

const baseComponents: Partial<Components> = {
  a: ({ children, href, ...rest }) => (
    <a className="map-md-a" href={href} target="_blank" rel="noreferrer" {...rest}>
      {children}
    </a>
  ),
  h1: ({ children }) => <h1 className="map-md-h1">{children}</h1>,
  h2: ({ children }) => <h2 className="map-md-h2">{children}</h2>,
  h3: ({ children }) => <h3 className="map-md-h3">{children}</h3>,
  p: ({ children }) => <p className="map-md-p">{children}</p>,
  ul: ({ children }) => <ul className="map-md-ul">{children}</ul>,
  ol: ({ children }) => <ol className="map-md-ol">{children}</ol>,
  li: ({ children }) => <li className="map-md-li">{children}</li>,
  blockquote: ({ children }) => <blockquote className="map-md-bq">{children}</blockquote>,
  code: ({ className, children, ...p }) => (
    <code className={className ? `map-md-code ${className}` : "map-md-code"} {...p}>
      {children}
    </code>
  ),
  pre: ({ children }) => <pre className="map-md-pre">{children}</pre>,
  hr: () => <hr className="map-md-hr" />,
  strong: ({ children }) => <strong className="map-md-strong">{children}</strong>,
  em: ({ children }) => <em className="map-md-em">{children}</em>,
};

/**
 * Renders model output that may include Markdown (headings, lists, **bold**).
 * Used in Market Analysis for reports and bull/bear text.
 */
export function MapMarkdown({ content, className = "map-md", compact }: MapMarkdownProps) {
  const t = (content || "").trim();
  if (!t) return null;
  return (
    <div className={compact ? `${className} map-md--compact` : className}>
      <ReactMarkdown components={baseComponents}>{t}</ReactMarkdown>
    </div>
  );
}
