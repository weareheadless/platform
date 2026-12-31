type ReturnValue = string | string[];

export type MarketingReturnQuery = {
  siteId?: ReturnValue;
  marketingSite?: ReturnValue;
};

/** Navigation only: leave validation to the destination, including for malformed values. */
export function marketingReturnValues(customerId: string, query: MarketingReturnQuery): string[] {
  const value = query.siteId ?? query.marketingSite;
  if (customerId === "all" || value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

export function withMarketingReturn(href: string, values: string[], key: "marketingSite" | "siteId" = "marketingSite"): string {
  if (!values.length) return href;
  const query = new URLSearchParams();
  for (const value of values) query.append(key, value);
  return `${href}${href.includes("?") ? "&" : "?"}${query}`;
}

export function MarketingReturnInputs({ values }: { values: string[] }) {
  return values.map((value, index) => <input key={index} type="hidden" name="marketingSite" value={value} />);
}
