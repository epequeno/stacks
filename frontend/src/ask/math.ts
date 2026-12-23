const FENCE_OPEN_RE = /^[ \t]*(?:>[ \t]*)* {0,3}(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE_RE = /^[ \t]*(?:>[ \t]*)* {0,3}(`{3,}|~{3,})[ \t]*$/;
const BLANK_LINE_RE = /^\r?\n[ \t]*(?:>[ \t]*)*\r?\n/;
const BLOCKQUOTE_PREFIX_RE = /^([ \t]*(?:>[ \t]*)+)/;
const TRAILING_NEWLINE_LINE_RE = /\n[ \t]*(?:>[ \t]*)*$/;

function countRun(text: string, start: number, ch: string): number {
  let end = start;
  while (end < text.length && text[end] === ch) {
    end += 1;
  }
  return end - start;
}

function findInlineCodeClose(text: string, from: number, tickCount: number): number {
  let i = from;
  while (i < text.length) {
    if (text[i] === "`") {
      const run = countRun(text, i, "`");
      if (run === tickCount) return i;
      i += run;
    } else {
      i += 1;
    }
  }
  return -1;
}

function findFencedBlockEnd(text: string, lineStart: number): number {
  const firstNl = text.indexOf("\n", lineStart);
  const firstEnd = firstNl === -1 ? text.length : firstNl;
  const firstLine = text.slice(lineStart, firstEnd).replace(/\r$/, "");
  const open = FENCE_OPEN_RE.exec(firstLine);
  if (!open) return -1;

  const fence = open[1];
  const info = open[2];
  if (fence[0] === "`" && info.includes("`")) return -1;

  if (firstNl === -1) return text.length;

  let pos = firstNl + 1;
  while (pos < text.length) {
    const nl = text.indexOf("\n", pos);
    const end = nl === -1 ? text.length : nl;
    const line = text.slice(pos, end).replace(/\r$/, "");
    const close = FENCE_CLOSE_RE.exec(line);
    if (close && close[1][0] === fence[0] && close[1].length >= fence.length) {
      return nl === -1 ? text.length : nl + 1;
    }
    if (nl === -1) return text.length;
    pos = nl + 1;
  }
  return text.length;
}

function findMathClose(text: string, from: number, closeChar: ")" | "]"): number {
  let i = from;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "\r" || ch === "\n") {
      if (BLANK_LINE_RE.test(text.slice(i))) {
        return -1;
      }
      i += 1;
      continue;
    }
    if (ch === "\\") {
      const slashes = countRun(text, i, "\\");
      if (slashes % 2 === 1 && text[i + slashes] === closeChar) {
        return i + slashes - 1;
      }
      i += slashes;
      continue;
    }
    i += 1;
  }
  return -1;
}

function wrapInlineMath(body: string): string {
  const trimmed = body.trim();
  if (!trimmed.includes("$")) {
    return `$${trimmed}$`;
  }
  let maxDollarRun = 1;
  for (let i = 0; i < trimmed.length; ) {
    if (trimmed[i] === "$") {
      const run = countRun(trimmed, i, "$");
      if (run > maxDollarRun) maxDollarRun = run;
      i += run;
    } else {
      i += 1;
    }
  }
  const fence = "$".repeat(maxDollarRun + 1);
  const padStart = trimmed.startsWith("$") ? " " : "";
  const padEnd = trimmed.endsWith("$") ? " " : "";
  return `${fence}${padStart}${trimmed}${padEnd}${fence}`;
}

/**
 * Convert LaTeX `\(...\)` and `\[...\]` delimiters into `$...$` / `$$...$$`
 * so `remark-math` + `rehype-katex` can render model responses that emit
 * standard LaTeX delimiters instead of dollar delimiters.
 *
 * Leaves fenced code blocks, inline code spans, escaped backslashes,
 * escaped Markdown links, and unclosed streaming delimiters untouched.
 */
export function normalizeMathDelimiters(text: string): string {
  if (!text.includes("\\(") && !text.includes("\\[")) {
    return text;
  }

  let out = "";
  let i = 0;

  while (i < text.length) {
    if (i === 0 || text[i - 1] === "\n") {
      const fenceEnd = findFencedBlockEnd(text, i);
      if (fenceEnd !== -1) {
        out += text.slice(i, fenceEnd);
        i = fenceEnd;
        continue;
      }
    }

    if (text[i] === "`") {
      const tickCount = countRun(text, i, "`");
      const closePos = findInlineCodeClose(text, i + tickCount, tickCount);
      if (closePos !== -1) {
        out += text.slice(i, closePos + tickCount);
        i = closePos + tickCount;
      } else {
        out += text.slice(i, i + tickCount);
        i += tickCount;
      }
      continue;
    }

    if (text[i] === "\\") {
      const slashes = countRun(text, i, "\\");
      const open = text[i + slashes];
      if (slashes % 2 === 1 && (open === "(" || open === "[")) {
        const openStart = i + slashes - 1;
        const bodyStart = i + slashes + 1;
        const closeChar = open === "(" ? ")" : "]";
        const closeSlash = findMathClose(text, bodyStart, closeChar);

        if (closeSlash !== -1) {
          const body = text.slice(bodyStart, closeSlash);
          const afterClose = closeSlash + 2;

          if (body.trim().length > 0) {
            if (open === "(") {
              if (slashes > 1) out += text.slice(i, openStart);
              out += wrapInlineMath(body);
              i = afterClose;
              continue;
            }

            // Avoid converting single-line escaped Markdown links like `\[text\](url)`.
            if (!body.includes("\n") && text[afterClose] === "(") {
              out += text.slice(i, afterClose);
              i = afterClose;
              continue;
            }

            if (slashes > 1) out += text.slice(i, openStart);

            const lineStart = text.lastIndexOf("\n", openStart - 1) + 1;
            const beforeOnLine = text.slice(lineStart, openStart);
            const bqMatch = BLOCKQUOTE_PREFIX_RE.exec(beforeOnLine);
            const bqPrefix = bqMatch ? bqMatch[1] : "";
            const hasTextBefore = beforeOnLine.slice(bqPrefix.length).trim().length > 0;

            const nextNl = text.indexOf("\n", afterClose);
            const afterOnLine = text.slice(afterClose, nextNl === -1 ? text.length : nextNl);
            const hasTextAfter = afterOnLine.trim().length > 0;

            if (hasTextBefore) {
              out += `\n${bqPrefix}`;
            }

            const startsWithNl = body.startsWith("\n") || body.startsWith("\r\n");
            const endsWithNl = TRAILING_NEWLINE_LINE_RE.test(body);

            let inner = body;
            if (!startsWithNl) {
              inner = `\n${bqPrefix}${inner.replace(/^[ \t]+/, "")}`;
            }
            if (!endsWithNl) {
              inner = `${inner.replace(/[ \t]+$/, "")}\n${bqPrefix}`;
            }

            out += `$$${inner}$$`;

            if (hasTextAfter) {
              out += `\n${bqPrefix}`;
              let nextPos = afterClose;
              while (nextPos < text.length && (text[nextPos] === " " || text[nextPos] === "\t")) {
                nextPos += 1;
              }
              i = nextPos;
            } else {
              i = afterClose;
            }
            continue;
          }
        }
      }

      out += text.slice(i, i + slashes);
      i += slashes;
      continue;
    }

    out += text[i];
    i += 1;
  }

  return out;
}
