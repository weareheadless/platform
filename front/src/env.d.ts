/**
 * The workspace's development content reader, named so the dev fallback in `kit/engine.ts` type
 * checks. It exists only under `astro dev` with `WH_REVIEW_SNAPSHOT` set (see `kit/dev-content.ts`);
 * a production build never resolves it, and the release refuses a bundle that mentions it.
 */
declare module "virtual:wh-review-content" {
	const engine: (request: Request) => Promise<Response>;
	export default engine;
}
