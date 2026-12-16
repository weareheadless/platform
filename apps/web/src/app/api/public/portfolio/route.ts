/**
 * The marketing site's public portfolio.
 *
 *   GET /api/public/portfolio
 *
 * Unauthenticated because it is public by construction: the payload holds only declared sites,
 * percentage scores and dated percentage series — no tenant configuration, traffic volume,
 * queries or page URLs. It runs behind the bare middleware, outside Clerk, with public CORS
 * for GET. A source failure answers 503 with the `{ error }` shape the front already treats as
 * no portfolio, so the section falls back honestly instead of inventing numbers.
 */
import { PublicPortfolioError, publicPortfolio } from "@/lib/public-portfolio";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const CORS = { "access-control-allow-origin": "*" } as const;
const SUCCESS_CACHE = "public, max-age=60, s-maxage=600, stale-while-revalidate=900";
const NO_STORE = "no-store";

function json(body: unknown, status: number, headers: Record<string, string>): Response {
  return Response.json(body, { status, headers: { ...CORS, ...headers } });
}

export async function GET(): Promise<Response> {
  try {
    const payload = await publicPortfolio();
    return json(payload, 200, { "cache-control": SUCCESS_CACHE });
  } catch (error) {
    const message = error instanceof PublicPortfolioError ? error.message : "the public portfolio is unavailable";
    return json({ error: message }, 503, { "cache-control": NO_STORE });
  }
}

export function OPTIONS(): Response {
  return new Response(null, {
    status: 204,
    headers: {
      ...CORS,
      "access-control-allow-methods": "GET, OPTIONS",
      "access-control-allow-headers": "accept, content-type",
      "cache-control": SUCCESS_CACHE,
    },
  });
}
