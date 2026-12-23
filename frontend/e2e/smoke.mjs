import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FRONTEND_DIR = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(FRONTEND_DIR, "..");

function assert(condition, message) {
  if (!condition) throw new Error(`E2E assertion failed: ${message}`);
}

function escapePdfText(text) {
  return text.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function writeTestPdf(filePath, pages) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const pageIds = pages.map((_, i) => 4 + i * 2);
  const contentIds = pages.map((_, i) => 5 + i * 2);
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pages.length} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  for (let i = 0; i < pages.length; i += 1) {
    const stream = `BT /F1 18 Tf 72 700 Td (${escapePdfText(pages[i])}) Tj ET`;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentIds[i]} 0 R >>`,
    );
    objects.push(`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`);
  }

  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (let i = 0; i < objects.length; i += 1) {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xrefOffset = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i += 1) {
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  fs.writeFileSync(filePath, pdf);
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      srv.close(() => resolve(addr.port));
    });
  });
}

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    process.env.CHROMIUM_PATH,
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return undefined;
}

function findBackendBinary() {
  const candidates = [
    process.env.STACKS_E2E_BACKEND,
    path.join(REPO_ROOT, "backend/target/debug/book-reader"),
    path.join(REPO_ROOT, "backend/target/release/book-reader"),
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error(
    "Backend binary not found; run `just backend-build` or set STACKS_E2E_BACKEND.",
  );
}

async function waitForHealth(baseUrl, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) {
        const body = await res.json();
        if (body.ok && !body.indexing && body.counts?.indexed >= 2) {
          return body;
        }
      }
    } catch {
      // keep waiting until daemon is listening
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Backend at ${baseUrl} did not finish indexing within ${timeoutMs}ms`);
}

function startMockOpenRouter() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      if (req.method === "POST" && req.url === "/v1/chat/completions") {
        req.resume();
        req.on("end", () => {
          res.writeHead(200, {
            "Content-Type": "text/event-stream",
            "Cache-Control": "no-cache",
          });
          res.write(
            'data: {"choices":[{"delta":{"content":"Start with **Calculus Notes** [1]."}}]}\n\n',
          );
          res.write('data: {"usage":{"total_tokens":12}}\n\n');
          res.write("data: [DONE]\n\n");
          res.end();
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}/v1` });
    });
  });
}

async function run() {
  const distDir = path.join(FRONTEND_DIR, "dist");
  assert(
    fs.existsSync(path.join(distDir, "index.html")),
    "frontend/dist/index.html missing; run `just frontend-build` first",
  );
  const backendBin = findBackendBinary();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "stacks-e2e-"));
  const booksDir = path.join(tmpDir, "books");
  const dataDir = path.join(tmpDir, "data");
  const cacheDir = path.join(tmpDir, "cache");
  const screenshotsDir = path.join(dataDir, "screenshots");
  fs.mkdirSync(booksDir, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(cacheDir, { recursive: true });

  writeTestPdf(path.join(booksDir, "math/calculus-notes.pdf"), [
    "Calculus Notes Page One: derivatives and limits.",
    "Calculus Notes Page Two: integration by parts.",
  ]);
  writeTestPdf(path.join(booksDir, "cs/algorithms-primer.pdf"), [
    "Algorithms Primer Page One: graph traversal.",
  ]);

  const mockAi = await startMockOpenRouter();
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  let daemonLogs = "";
  const daemon = spawn(backendBin, [], {
    env: {
      ...process.env,
      BOOK_READER_BOOKS_DIR: booksDir,
      BOOK_READER_DATA_DIR: dataDir,
      BOOK_READER_CACHE_DIR: cacheDir,
      BOOK_READER_SCREENSHOTS_DIR: screenshotsDir,
      BOOK_READER_FRONTEND_DIST: distDir,
      BOOK_READER_PORT: String(port),
      BOOK_READER_OPENROUTER_API_KEY: "test-e2e-key",
      BOOK_READER_OPENROUTER_BASE_URL: mockAi.baseUrl,
      RUST_LOG: "warn",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  daemon.stdout.on("data", (d) => {
    daemonLogs += d.toString();
  });
  daemon.stderr.on("data", (d) => {
    daemonLogs += d.toString();
  });

  let browser;
  const pageErrors = [];
  try {
    await waitForHealth(baseUrl);

    const executablePath = findChrome();
    browser = await chromium.launch({
      headless: true,
      ...(executablePath ? { executablePath } : {}),
    });
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const page = await context.newPage();
    page.on("pageerror", (err) => pageErrors.push(err.message));

    // 1. Library catalog loads, shows Last indexed without overlap, searches & filters.
    await page.goto(baseUrl, { waitUntil: "networkidle" });
    await page.waitForSelector('[data-doc-id]');
    const initialCards = await page.locator("[data-doc-id]").count();
    assert(initialCards === 2, `expected 2 indexed books, saw ${initialCards}`);

    // Confirm sidebar "Last indexed" footer does not overlap the navigation list above it.
    const railOverlap = await page.evaluate(() => {
      const foot = document.querySelector(".rail-foot")?.getBoundingClientRect();
      const scroll = document.querySelector(".rail-scroll")?.getBoundingClientRect();
      if (!foot || !scroll) return false;
      return foot.top < scroll.bottom - 1;
    });
    assert(!railOverlap, "sidebar footer overlaps scrollable rail content");

    // Search narrows results and clearing restores all books.
    const searchInput = page.locator('input[type="search"]');
    await searchInput.fill("calculus");
    await page.waitForFunction(
      () => document.querySelectorAll("[data-doc-id]").length === 1,
    );
    await searchInput.fill("");
    await page.waitForFunction(
      () => document.querySelectorAll("[data-doc-id]").length === 2,
    );

    // 2. Open book in reader, verify PDF.js canvas renders non-blank pixels & text layer.
    await page.locator("[data-doc-id] a", { hasText: "calculus-notes" }).first().click();
    await page.waitForURL(/\/read\/\d+/);
    await page.waitForFunction(() => {
      const canvases = Array.from(document.querySelectorAll(".pdf-page canvas")).filter(
        (c) => c.width > 0 && c.height > 0,
      );
      if (canvases.length === 0) return false;
      const ctx = canvases[0].getContext("2d");
      if (!ctx) return false;
      const data = ctx.getImageData(0, 0, canvases[0].width, canvases[0].height).data;
      let ink = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] > 0 && (data[i] < 245 || data[i + 1] < 245 || data[i + 2] < 245)) {
          ink += 1;
          if (ink > 20) return true;
        }
      }
      return false;
    });
    const textSpans = await page.locator(".pdf-page .textLayer span").count();
    assert(textSpans > 0, "expected PDF.js textLayer spans to render");

    // Confirm the reader toolbar stays pinned at top=0 and the outer document cannot scroll.
    const readerPin = await page.evaluate(() => {
      window.scrollTo(0, 200);
      const toolbar = document.querySelector(".reader-toolbar");
      return {
        scrollY: window.scrollY,
        docScrollH: document.documentElement.scrollHeight,
        docClientH: document.documentElement.clientHeight,
        toolbarTop: toolbar ? toolbar.getBoundingClientRect().top : -1,
      };
    });
    assert(
      readerPin.scrollY === 0 &&
        readerPin.docScrollH <= readerPin.docClientH &&
        Math.abs(readerPin.toolbarTop) < 0.5,
      `reader toolbar drifted from top of viewport: ${JSON.stringify(readerPin)}`,
    );

    // 3. Create a note in the Notes panel and confirm persistence across reload.
    await page.getByRole("button", { name: "Notes", exact: true }).click();
    const noteBox = page.locator(".note-form textarea");
    await noteBox.fill("Verify chain rule before chapter 2");
    await page.locator(".note-form button[type='submit'], .note-form button.btn").first().click();
    await page.waitForFunction(() =>
      (document.body.textContent ?? "").includes("Verify chain rule before chapter 2"),
    );
    await page.reload({ waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Notes", exact: true }).click();
    await page.waitForFunction(() =>
      (document.body.textContent ?? "").includes("Verify chain rule before chapter 2"),
    );

    // 4. Save a screenshot via API and verify it appears on /screenshots.
    const docId = Number(new URL(page.url()).pathname.split("/").pop());
    const tinyPng =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    const shotResp = await page.evaluate(
      async ({ docId, tinyPng }) => {
        const res = await fetch("/api/screenshots", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            doc_id: docId,
            page: 1,
            media_type: "image/png",
            data_base64: tinyPng,
          }),
        });
        return { ok: res.ok, body: await res.json() };
      },
      { docId, tinyPng },
    );
    assert(shotResp.ok, "saving fixture screenshot failed");

    await page.goto(`${baseUrl}/screenshots`, { waitUntil: "networkidle" });
    await page.waitForSelector(".screenshot-card img");
    const shotCount = await page.locator(".screenshot-card").count();
    assert(shotCount === 1, `expected 1 screenshot card, saw ${shotCount}`);

    // 5. Ask page: send a chat via mock OpenRouter, open sidebar ⋯ menu, and delete the chat.
    await page.goto(`${baseUrl}/ask`, { waitUntil: "networkidle" });
    const composer = page.locator("textarea").first();
    await composer.fill("Where should I start for calculus?");
    await page.getByRole("button", { name: "Send" }).click();
    await page.waitForFunction(() =>
      (document.body.textContent ?? "").includes("Start with Calculus Notes"),
    );
    await page.waitForSelector(".ask-chat-row .ask-chat-more");
    await page.locator(".ask-chat-row .ask-chat-more").first().click();
    await page.getByRole("menuitem", { name: "Delete chat" }).click();
    await page.locator(".ask-confirm .ask-danger-button").click();
    await page.waitForFunction(
      () => document.querySelectorAll(".ask-chat-row").length === 0,
    );

    assert(
      pageErrors.length === 0,
      `uncaught page errors: ${pageErrors.join("; ")}`,
    );
    console.log("PASS: browser E2E smoke (catalog, reader PDF.js, notes persistence, screenshots, Ask chat & delete menu)");
  } catch (err) {
    if (daemonLogs.trim()) {
      console.error(`--- daemon logs ---\n${daemonLogs}`);
    }
    throw err;
  } finally {
    if (browser) await browser.close();
    daemon.kill("SIGTERM");
    mockAi.server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
