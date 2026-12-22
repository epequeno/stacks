export type IconName =
  | "book"
  | "unread"
  | "missing"
  | "folder"
  | "activity"
  | "refresh"
  | "chevron-right"
  | "chevron-down"
  | "close"
  | "menu"
  | "search"
  | "list"
  | "grid"
  | "ask"
  | "plus"
  | "send"
  | "image"
  | "copy"
  | "retry"
  | "stop"
  | "dots"
  | "edit"
  | "check"
  | "chat"
  | "star";

const PATHS: Record<IconName, string> = {
  book: "M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5zM4 20.5A2.5 2.5 0 0 1 6.5 18H20v3H6.5A2.5 2.5 0 0 1 4 20.5zM8 7h8M8 11h6",
  unread: "M6 4h12v17l-6-4-6 4z",
  missing: "M12 3 2.5 20h19zM12 9v5M12 17.5v.1",
  folder: "M3 6h7l2 2h9v11H3z",
  activity: "M3 12h4l2-7 4 14 2-7h6",
  refresh: "M20 7v5h-5M4 17v-5h5M6.1 9A7 7 0 0 1 19 8M17.9 15A7 7 0 0 1 5 16",
  "chevron-right": "M9 6l6 6-6 6",
  "chevron-down": "M6 9l6 6 6-6",
  close: "M6 6l12 12M18 6 6 18",
  menu: "M4 7h16M4 12h16M4 17h16",
  search: "M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM15.5 15.5 20 20",
  list: "M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01",
  grid: "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z",
  ask: "M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-6 4V6a2 2 0 0 1 2-2zM7 9h10M7 13h6",
  plus: "M12 5v14M5 12h14",
  send: "M12 20V4M5 11l7-7 7 7",
  image: "M4 4h16v16H4zM4 16l5-5 4 4 4-5 3 4M9 8.5a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0z",
  copy: "M8 8h12v13H8zM16 5V3H3v13h2",
  retry: "M20 7v5h-5M4 17v-5h5M6.1 9A7 7 0 0 1 19 8M17.9 15A7 7 0 0 1 5 16",
  stop: "M7 7h10v10H7z",
  dots: "M5 12h.01M12 12h.01M19 12h.01",
  edit: "M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4",
  check: "M5 12l4 4L19 6",
  chat: "M4 5h16v11H9l-5 4z",
  star: "M12 3.5l2.6 5.3 5.9.9-4.2 4.1 1 5.9-5.3-2.8-5.3 2.8 1-5.9L3.5 9.7l5.9-.9z",
};

export function Icon({
  name,
  size = 18,
  filled = false,
}: {
  name: IconName;
  size?: number;
  filled?: boolean;
}) {
  return (
    <svg
      className="icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={filled ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
