/**
 * In-memory handoff contract from Platform's validated market-intelligence read to Editorial's
 * offline research commissioning adapter (`c426966`).
 *
 * It carries only the original provider GET responses and the Platform-computed canonical
 * companion digest. It carries no credentials, profile, time, coverage or model call. It is
 * intentionally separate from the small public `MarketIntelligenceReadResult`, which remains the
 * default for non-editorial consumers.
 *
 * Be careful: this object is a contract boundary to another service's test/adaptation layer, not a
 * public wire route. Platform never performs a re-fetch for it; it is only produced from a single
 * two-GET read that already passed Platform validation. `envelopeDigest` is `null` only for an
 * explicit missing-companion 404 response pair, which Editorial maps to its `companion_missing`
 * hold and never to a no-change skip.
 */
export const MARKET_INTELLIGENCE_EDITORIAL_HANDOFF_SCHEMA = "platform-market-intelligence-handoff/1" as const;

export type MarketIntelligenceProviderResponse = {
  status: number;
  body: unknown;
};

export type MarketIntelligenceEditorialHandoff = {
  schemaVersion: typeof MARKET_INTELLIGENCE_EDITORIAL_HANDOFF_SCHEMA;
  legacyResponse: MarketIntelligenceProviderResponse;
  companionResponse: MarketIntelligenceProviderResponse;
  /**
   * Platform canonical sha256 of the validated `market-intelligence/1` companion, or `null` only
   * for a missing-companion 404 pair where no companion envelope exists.
   */
  envelopeDigest: string | null;
};
