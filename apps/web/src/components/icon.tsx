const PATHS: Record<string, string> = {
  newsletter: "M3 6.5h18v11H3z M3 7l9 6.5L21 7",
  articles: "M6 3h9l4 4v14H6z M14 3v5h5 M9 12h7 M9 16h7",
  social: "M4 5h16v11H9l-5 4z M8 9.5h8 M8 12.5h5",
  website: "M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18z M3.5 12h17 M12 3c2.5 2.6 3.6 5.6 3.6 9s-1.1 6.4-3.6 9 M12 3C9.5 5.6 8.4 8.6 8.4 12s1.1 6.4 3.6 9",
  alert: "M12 4l9 16H3z M12 10v4.5 M12 17.2v.3",
  link: "M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1 M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1",
  check: "M5 12.5l4.5 4.5L19 7.5",
  arrow: "M7 17L17 7 M9 7h8v8",
  clock: "M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18z M12 7v5l3.5 2",
  spark: "M12 3v4 M12 17v4 M3 12h4 M17 12h4 M6 6l2.5 2.5 M15.5 15.5L18 18 M6 18l2.5-2.5 M15.5 8.5L18 6",
};

/** A small line icon in the brand's stroke style. Decorative: the text next to it says the same. */
export function Icon({ name, size = 20 }: { name: string; size?: number }) {
  const d = PATHS[name] ?? PATHS.spark!;
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {d.split(" M").map((segment, index) => (
        <path key={index} d={index === 0 ? segment : `M${segment}`} />
      ))}
    </svg>
  );
}
