import { useEffect, useState } from "react";
import { api } from "../api";
import { errorMessage } from "../format";
import type { DocumentDetail } from "../types";
import {
  isValidCitationHash,
  parseCitationSearch,
  validateCitationPage,
  type CitationVisit,
} from "./citations";
import { CitationProblem } from "./CitationProblem";
import { Reader } from "./Reader";

type CitationState =
  | { status: "loading" }
  | { status: "problem"; title: string; message: string; docId?: number }
  | {
      status: "ready";
      doc: DocumentDetail;
      citation: CitationVisit;
    };

export function CitationReader({
  hash,
  search,
  daemonPort,
}: {
  hash: string;
  search: string;
  daemonPort: number | null;
}) {
  const [state, setState] = useState<CitationState>({ status: "loading" });

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    setState({ status: "loading" });
    if (!isValidCitationHash(hash)) {
      setState({
        status: "problem",
        title: "Invalid citation link",
        message:
          "This citation link does not contain a valid 64-character edition hash.",
      });
      return;
    }
    const parsed = parseCitationSearch(search);
    const citedPage = parsed.page;
    if (parsed.error || citedPage == null) {
      setState({
        status: "problem",
        title: "Invalid citation link",
        message: parsed.error ?? "This citation link has an invalid PDF page.",
      });
      return;
    }
    const load = async () => {
      try {
        const doc = await api.docByHash(hash, { signal: controller.signal });
        if (cancelled) return;
        if (doc.missing) {
          setState({
            status: "problem",
            title: "PDF missing for this edition",
            message:
              "This edition is in the library, but its PDF file is missing on disk. Reading history and local marks are preserved. Restore the file and rescan to open this citation.",
          });
          return;
        }
        const pageError = validateCitationPage(citedPage, doc.pages);
        if (pageError) {
          setState({
            status: "problem",
            title: "Citation page unavailable",
            message: pageError,
            docId: doc.id,
          });
          return;
        }
        setState({
          status: "ready",
          doc,
          citation: { page: citedPage, point: parsed.point },
        });
      } catch (error) {
        if (cancelled) return;
        const message = errorMessage(error);
        const unknown = message.toLowerCase().includes("edition not found");
        setState({
          status: "problem",
          title: unknown ? "Edition not found" : "Could not open citation",
          message: unknown
            ? "This citation points to an edition that is not in this Stacks library. A different file at an old path is never substituted."
            : message,
        });
      }
    };
    void load();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [hash, search]);

  if (state.status === "loading") {
    return <p className="muted reader-loading">Opening citation…</p>;
  }
  if (state.status === "problem") {
    return (
      <CitationProblem
        title={state.title}
        message={state.message}
        docId={state.docId}
      />
    );
  }
  return (
    <Reader
      key={`${state.doc.id}:${state.citation.page}`}
      docId={state.doc.id}
      citation={state.citation}
      daemonPort={daemonPort}
    />
  );
}
