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
  gear: "M12 9a3 3 0 1 0 0 6a3 3 0 1 0 0-6z M19.4 13.5l1.6 1.2-2 3.4-1.9-.7a7 7 0 0 1-2.1 1.2L14.7 21h-4l-.3-2.4a7 7 0 0 1-2.1-1.2l-1.9.7-2-3.4 1.6-1.2a7 7 0 0 1 0-2.9L4.4 9.4l2-3.4 1.9.7a7 7 0 0 1 2.1-1.2L10.7 3h4l.3 2.4a7 7 0 0 1 2.1 1.2l1.9-.7 2 3.4-1.6 1.2a7 7 0 0 1 0 2.9z",
  layers: "M12 3l9 5-9 5-9-5z M3 13l9 5 9-5 M3 17.5l9 5 9-5",
  inbox: "M3 13l3-8h12l3 8 M3 13v6h18v-6 M3 13h5l1.5 2.5h5L16 13h5",
  pulse: "M3 12h4l2.5-6 4 12 2.5-6H21",
  send: "M5 12h13 M13 6l6 6-6 6",
  undo: "M9 7L4 12l5 5 M4 12h10a6 6 0 0 1 0 12",
  phone: "M8 3h8a1.5 1.5 0 0 1 1.5 1.5v15A1.5 1.5 0 0 1 16 21H8a1.5 1.5 0 0 1-1.5-1.5v-15A1.5 1.5 0 0 1 8 3z M11 18h2",
  desktop: "M3 5h18v11H3z M9 20h6 M12 16v4",
  external: "M14 4h6v6 M20 4l-9 9 M18 14v6H4V6h6",
  spark: "M12 3v4 M12 17v4 M3 12h4 M17 12h4 M6 6l2.5 2.5 M15.5 15.5L18 18 M6 18l2.5-2.5 M15.5 8.5L18 6",
};

/** A small line icon in the brand's stroke style. Decorative: the text next to it says the same. */
export function Icon({ name, size = 20 }: { name: string; size?: number }) {
  const d = PATHS[name] ?? PATHS.spark!;
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {d.split(" M").map((segment, index) => (
        <path key={index} d={index === 0 ? segment : `M${segment}`} />
      ))}
    </svg>
  );
}
