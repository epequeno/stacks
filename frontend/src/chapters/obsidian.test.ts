import { describe, expect, it } from "vitest";
import {
  buildObsidianNewUri,
  buildObsidianOpenUri,
  obsidianDestinationPath,
} from "./obsidian";

const vault = "Fieldbook & Notes #1 100% Café";
const folder = "Books/Algorithm & Design #2";
const filename = "05 - Graph 50% & #1 图.md";
const combined = `${folder}/${filename}`;

describe("Obsidian handoff URIs", () => {
  it("percent-encodes each query parameter exactly once", () => {
    const open = buildObsidianOpenUri(vault, folder, filename);
    expect(open.startsWith("obsidian://open?")).toBe(true);
    expect(open).toContain(
      "vault=Fieldbook%20%26%20Notes%20%231%20100%25%20Caf%C3%A9",
    );
    expect(open).toContain(
      "file=Books%2FAlgorithm%20%26%20Design%20%232%2F05%20-%20Graph%2050%25%20%26%20%231%20%E5%9B%BE.md",
    );
    expect(open).not.toContain(" ");
    expect(open).not.toContain("Fieldbook & Notes");

    const parsed = new URL(open);
    expect(parsed.protocol).toBe("obsidian:");
    expect(parsed.searchParams.get("vault")).toBe(vault);
    expect(parsed.searchParams.get("file")).toBe(combined);
    expect([...parsed.searchParams.keys()]).toEqual(["vault", "file"]);
  });

  it("keeps create distinct from open and never sends overwrite, append or selection", () => {
    const open = buildObsidianOpenUri(vault, folder, filename);
    const created = buildObsidianNewUri(vault, folder, filename);
    expect(created.startsWith("obsidian://new?")).toBe(true);
    expect(created).not.toBe(open);
    const parsed = new URL(created);
    expect(parsed.searchParams.get("vault")).toBe(vault);
    expect(parsed.searchParams.get("file")).toBe(combined);
    expect([...parsed.searchParams.keys()]).toEqual(["vault", "file"]);
    for (const forbidden of [
      "overwrite",
      "append",
      "content",
      "selection",
      "selected",
      "text",
    ]) {
      expect(created).not.toContain(`${forbidden}=`);
    }
  });

  it("renders a manual destination path from the same stored fields", () => {
    expect(obsidianDestinationPath(vault, folder, filename)).toBe(
      `${vault}/${folder}/${filename}`,
    );
  });
});
