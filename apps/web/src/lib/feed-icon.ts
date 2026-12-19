import type { FeedEntry } from "./feed";

/** The icon name for a feed entry's source, or for what an item actually is. */
export function entryIcon(entry: FeedEntry): string {
  if (entry.source === "item") {
    const kind = entry.preview.kind;
    return kind === "newsletter"
      ? "newsletter"
      : kind === "article"
        ? "articles"
        : kind === "page-change"
          ? "website"
          : "social";
  }
  switch (entry.source) {
    case "research":
      return "spark";
    case "message":
      return "inbox";
    case "publish":
      return "check";
    case "numbers":
      return "pulse";
    default:
      return "spark";
  }
}
