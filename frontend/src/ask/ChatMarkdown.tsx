import { useMemo } from "react";
import ReactMarkdown from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import "katex/dist/katex.min.css";
import type { AiSource } from "../types";
import { normalizeMathDelimiters } from "./math";

interface MarkdownNode {
  type: string;
  value?: string;
  url?: string;
  children?: MarkdownNode[];
}

function citationRemarkPlugin(sources: AiSource[], citationPrefix: string) {
  const known = new Set(sources.map((source) => source.n));
  const visit = (node: MarkdownNode) => {
    if (!node.children) return;
    const next: MarkdownNode[] = [];
    for (const child of node.children) {
      if (
        child.type === "text" &&
        typeof child.value === "string" &&
        /\[\d+\]/.test(child.value)
      ) {
        const parts = child.value.split(/(\[\d+\])/g);
        for (const part of parts) {
          if (!part) continue;
          const match = /^\[(\d+)\]$/.exec(part);
          const number = match ? Number(match[1]) : null;
          if (number != null && known.has(number)) {
            next.push({
              type: "link",
              url: `#${citationPrefix}${number}`,
              children: [{ type: "text", value: `[${number}]` }],
            });
          } else {
            next.push({ type: "text", value: part });
          }
        }
      } else {
        if (
          child.type !== "code" &&
          child.type !== "inlineCode" &&
          child.type !== "math" &&
          child.type !== "inlineMath"
        ) {
          visit(child);
        }
        next.push(child);
      }
    }
    node.children = next;
  };
  return () => (tree: MarkdownNode) => {
    visit(tree);
  };
}

export function ChatMarkdown({
  text,
  sources,
  citationPrefix = "ask-source-",
}: {
  text: string;
  sources: AiSource[];
  citationPrefix?: string;
}) {
  const plugins = useMemo(
    () => [remarkGfm, remarkMath, citationRemarkPlugin(sources, citationPrefix)],
    [sources, citationPrefix],
  );
  const renderedText = useMemo(() => normalizeMathDelimiters(text), [text]);
  return (
    <div className="ask-markdown">
      <ReactMarkdown
        remarkPlugins={plugins as never}
        rehypePlugins={[[rehypeKatex, { throwOnError: false, strict: false }]]}
        components={{
          a({ href, children, ...props }) {
            if (href?.startsWith(`#${citationPrefix}`)) {
              return (
                <a
                  {...props}
                  href={href}
                  className="ask-citation"
                  onClick={(event) => {
                    event.preventDefault();
                    document
                      .getElementById(href.slice(1))
                      ?.scrollIntoView({ behavior: "smooth", block: "nearest" });
                  }}
                >
                  {children}
                </a>
              );
            }
            if (href && /^https?:\/\//i.test(href)) {
              return (
                <a {...props} href={href} target="_blank" rel="noreferrer noopener">
                  {children}
                </a>
              );
            }
            return (
              <a {...props} href={href}>
                {children}
              </a>
            );
          },
          img({ alt, src }) {
            return src ? (
              <a href={src} target="_blank" rel="noreferrer noopener">
                {alt || "image"}
              </a>
            ) : (
              <span>{alt || "image"}</span>
            );
          },
        }}
      >
        {renderedText}
      </ReactMarkdown>
    </div>
  );
}
