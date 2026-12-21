import { cpSync, existsSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pdfjs = resolve(root, "node_modules/pdfjs-dist");
const out = resolve(root, "public/pdfjs");
if (!existsSync(pdfjs)) {
  console.error("pdfjs-dist not installed; run npm install first");
  process.exit(1);
}
mkdirSync(out, { recursive: true });
for (const dir of ["cmaps", "standard_fonts"]) {
  const src = resolve(pdfjs, dir);
  const dst = resolve(out, dir);
  if (existsSync(src)) {
    cpSync(src, dst, { recursive: true });
  }
}
console.log("copied pdf.js cmaps and standard fonts into public/pdfjs");
