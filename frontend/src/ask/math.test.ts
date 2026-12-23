import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ChatMarkdown } from "./ChatMarkdown";
import { normalizeMathDelimiters } from "./math";

function renderMarkdown(text: string): string {
  return renderToStaticMarkup(
    createElement(ChatMarkdown, {
      text,
      sources: [
        {
          n: 1,
          doc_id: 91,
          title: "Foundations of Machine Learning and AI",
          author: null,
          chapter_title: null,
          page: 30,
        },
      ],
    }),
  );
}

describe("normalizeMathDelimiters", () => {
  it("converts inline \\(...\\) and multi-line \\[...\\] delimiters", () => {
    const raw = [
      "Yes—with one wording clarification. The statement [1, p. 30],",
      "",
      "\\[",
      "A=B \\iff (\\forall x)[x\\in A \\iff x\\in B],",
      "\\]",
      "",
      "means:",
      "",
      "> \\(A\\) and \\(B\\) are equal exactly when, **for every possible object \\(x\\)**, \\(x\\in A\\) if and only if \\(x\\in B\\).",
      "",
      "It differs from (\\(\\exists x[x\\in A]\\)). The quantifier is \\(\\forall\\), not \\(\\exists\\) [1].",
    ].join("\n");

    const normalized = normalizeMathDelimiters(raw);
    expect(normalized).toContain("$$\nA=B \\iff (\\forall x)[x\\in A \\iff x\\in B],\n$$");
    expect(normalized).toContain("**for every possible object $x$**");
    expect(normalized).toContain("($\\exists x[x\\in A]$)");
    expect(normalized).toContain("The quantifier is $\\forall$, not $\\exists$ [1].");

    const html = renderMarkdown(raw);
    expect(html).toContain('class="katex-display"');
    expect(html).toContain('class="katex"');
    expect(html).toContain('class="ask-citation"');
    // Strip KaTeX's internal <annotation> source tags and verify no raw LaTeX leaked into visible text.
    const visibleHtml = html.replace(/<annotation[^>]*>[\s\S]*?<\/annotation>/g, "");
    expect(visibleHtml).not.toContain("\\iff");
    expect(visibleHtml).not.toContain("\\forall");
    expect(visibleHtml).not.toContain("\\exists");
    expect(visibleHtml).not.toContain("\\in");
  });

  it("renders single-line and paragraph-embedded \\[...\\] as display math", () => {
    const single = renderMarkdown("\\[ A = B \\]");
    expect(single).toContain('class="katex-display"');

    const embedded = renderMarkdown("Consider \\[ A = B \\] where sets match.");
    expect(embedded).toContain('class="katex-display"');
    expect(embedded).toContain("Consider");
    expect(embedded).toContain("where sets match.");
  });

  it("preserves blockquote prefixes on display math", () => {
    const single = normalizeMathDelimiters("> \\[ A = B \\]");
    expect(single).toBe("> $$\n> A = B\n> $$");
    expect(renderMarkdown("> \\[ A = B \\]")).toContain('class="katex-display"');

    const multi = normalizeMathDelimiters("> \\[\n> A = B\n> \\]");
    expect(multi).toBe("> $$\n> A = B\n> $$");
    expect(renderMarkdown("> \\[\n> A = B\n> \\]")).toContain('class="katex-display"');
  });

  it("uses double-dollar inline fence when \\(...\\) contains a literal dollar sign", () => {
    const html = renderMarkdown("Price is \\(\\$5 + x\\).");
    expect(html).toContain('class="katex"');
    expect(html).not.toContain('class="katex-display"');
    expect(html).not.toContain("katex-error");
  });

  it("handles LaTeX line breaks with spacing options inside \\[...\\] and escaped backslashes", () => {
    const raw = "\\[\na = b \\\\[4pt]\nc = d\n\\]";
    expect(normalizeMathDelimiters(raw)).toBe("$$\na = b \\\\[4pt]\nc = d\n$$");
    expect(renderMarkdown(raw)).toContain('class="katex-display"');

    expect(normalizeMathDelimiters("Escaped \\\\(not math\\\\) stays literal")).toBe(
      "Escaped \\\\(not math\\\\) stays literal",
    );
  });

  it("does not touch fenced code blocks or inline code spans", () => {
    const raw = [
      "Inline `\\(x + 1\\)` and ``\\[a = b\\]`` stay code.",
      "",
      "```tex",
      "\\[",
      "x \\in A",
      "\\]",
      "\\(y\\)",
      "```",
      "",
      "~~~",
      "\\(z\\)",
      "~~~",
    ].join("\n");
    expect(normalizeMathDelimiters(raw)).toBe(raw);
  });

  it("does not corrupt escaped markdown links, empty delimiters, or cross-paragraph pairs", () => {
    expect(normalizeMathDelimiters("See \\[docs\\](https://example.com).")).toBe(
      "See \\[docs\\](https://example.com).",
    );
    expect(normalizeMathDelimiters("Empty \\(\\) and \\[\\] stay.")).toBe(
      "Empty \\(\\) and \\[\\] stay.",
    );
    const crossPara = "First \\(a\n\nsecond b\\)";
    expect(normalizeMathDelimiters(crossPara)).toBe(crossPara);
  });

  it("leaves unclosed streaming delimiters intact until closed", () => {
    expect(normalizeMathDelimiters("Working on \\(x + 1")).toBe("Working on \\(x + 1");
    expect(normalizeMathDelimiters("\\[\nA = B")).toBe("\\[\nA = B");
  });

  it("leaves existing $ and $$ math unchanged", () => {
    const raw = "Inline $x \\in A$ and display:\n\n$$\nA = B\n$$";
    expect(normalizeMathDelimiters(raw)).toBe(raw);
  });
});
