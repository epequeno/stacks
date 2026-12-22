import {
  useCallback,
  useEffect,
  useState,
  type AnchorHTMLAttributes,
  type MouseEvent,
} from "react";

export interface LocationState {
  pathname: string;
  search: string;
}

function currentLocation(): LocationState {
  return { pathname: window.location.pathname, search: window.location.search };
}

export function navigate(to: string, opts: { replace?: boolean } = {}) {
  if (opts.replace) {
    window.history.replaceState(null, "", to);
  } else {
    window.history.pushState(null, "", to);
  }
  window.dispatchEvent(new PopStateEvent("popstate"));
}

export function useLocation(): LocationState {
  const [loc, setLoc] = useState<LocationState>(currentLocation);
  useEffect(() => {
    const onChange = () => setLoc(currentLocation());
    window.addEventListener("popstate", onChange);
    return () => window.removeEventListener("popstate", onChange);
  }, []);
  return loc;
}

export function useSearchParams(): [
  URLSearchParams,
  (patch: Record<string, string | null>, opts?: { replace?: boolean }) => void,
] {
  const loc = useLocation();
  const params = new URLSearchParams(loc.search);
  const update = useCallback(
    (
      patch: Record<string, string | null>,
      opts: { replace?: boolean } = { replace: true },
    ) => {
      const next = new URLSearchParams(window.location.search);
      for (const [k, v] of Object.entries(patch)) {
        if (v == null || v === "") next.delete(k);
        else next.set(k, v);
      }
      const qs = next.toString();
      navigate(`${window.location.pathname}${qs ? `?${qs}` : ""}`, opts);
    },
    [],
  );
  return [params, update];
}

interface LinkProps extends AnchorHTMLAttributes<HTMLAnchorElement> {
  to: string;
}

export function Link({ to, onClick, ...rest }: LinkProps) {
  const handle = (e: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(e);
    if (
      e.defaultPrevented ||
      e.button !== 0 ||
      e.metaKey ||
      e.ctrlKey ||
      e.shiftKey ||
      e.altKey ||
      rest.target === "_blank"
    ) {
      return;
    }
    e.preventDefault();
    navigate(to);
  };
  return <a href={to} onClick={handle} {...rest} />;
}

export type RouteMatch =
  | { name: "library" }
  | { name: "activity" }
  | { name: "screenshots" }
  | { name: "ask"; conversationId?: string }
  | { name: "reader"; docId: number }
  | { name: "citation"; hash: string }
  | { name: "notfound" };

export function matchRoute(pathname: string): RouteMatch {
  if (pathname === "/" || pathname === "") return { name: "library" };
  if (pathname === "/activity") return { name: "activity" };
  if (pathname === "/screenshots" || pathname === "/screenshots/") {
    return { name: "screenshots" };
  }
  if (pathname === "/ask" || pathname === "/ask/") return { name: "ask" };
  const ask = pathname.match(/^\/ask\/([^/]+)\/?$/);
  if (ask) {
    let conversationId = ask[1];
    try {
      conversationId = decodeURIComponent(conversationId);
    } catch {
      // Keep the raw segment; Ask shows a load error for an invalid id.
    }
    return { name: "ask", conversationId };
  }
  const citation = pathname.match(/^\/read\/by-hash\/([^/]+)\/?$/);
  if (citation) {
    let hash = citation[1];
    try {
      hash = decodeURIComponent(hash);
    } catch {
      // Keep the raw segment; citation validation rejects invalid links.
    }
    return { name: "citation", hash };
  }
  const m = pathname.match(/^\/read\/(\d+)\/?$/);
  if (m) return { name: "reader", docId: Number(m[1]) };
  return { name: "notfound" };
}
