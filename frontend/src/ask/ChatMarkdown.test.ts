import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { AiSource } from "../types";
import { ChatMarkdown } from "./ChatMarkdown";

function render(text: string, sources: AiSource[] = []): string {
  return renderToStaticMarkup(createElement(ChatMarkdown, { text, sources }));
}

describe("ChatMarkdown safety", () => {
  it("escapes raw HTML and event handlers", () => {
    const html = render(
      `<script>alert(1)</script><img src="x" onerror="alert(1)"><iframe src="https://evil.example"></iframe>`,
    );
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<iframe");
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;script&gt;");
  });

  it("strips unsafe link and image URLs", () => {
    const html = render(
      [
        "[click](javascript:alert(1))",
        "![pic](javascript:alert(1))",
        "[data](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)",
        "[vb](vbscript:msgbox(1))",
      ].join("\n\n"),
    );
    const lower = html.toLowerCase();
    expect(lower).not.toContain("javascript:");
    expect(lower).not.toContain("vbscript:");
    expect(lower).not.toContain("data:text/html");
    expect(html).not.toContain("<img");
  });

  it("opens external links in a new tab without opener access", () => {
    const html = render("[docs](https://example.com/page)");
    expect(html).toContain('href="https://example.com/page"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noreferrer noopener"');
  });

  it("renders math through the overridden katex version", () => {
    const html = render("$a^2+b^2=c^2$");
    expect(html).toContain("katex");
    expect(html).toContain("a");
  });
});
