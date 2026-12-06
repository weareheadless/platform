// Which design does the picker choose for a brief? Costs one model call.
//   node apps/web/scripts/pick-design-test.mjs "<brief>"
import { readFileSync } from "node:fs";

const env = readFileSync("/SOCIAL/configs/llm.env", "utf8");
// Same order as the app's chain (apps/web/src/lib/llm.ts): OPENCODE, COMMANDCODE, OPENROUTER.
const PROVIDERS = [
	{ name: "OPENCODE", baseUrl: "https://opencode.ai/inference/openai/v1", model: "deepseek-v4.1-flash" },
	{ name: "COMMANDCODE", baseUrl: "https://api.commandcode.ai/provider/v1", model: "deepseek/deepseek-v4.1-flash" },
	{ name: "OPENROUTER", baseUrl: "https://openrouter.ai/api/v1", model: "deepseek/deepseek-v4.1-flash" },
];
const keys = Object.fromEntries(PROVIDERS.map((p) => [p.name, env.match(new RegExp(`^${p.name}=(.*)$`, "m"))?.[1]?.replace(/["']/g, "").trim()]));

const designs = Object.fromEntries(
	["atelier", "volt", "hearth", "meridian", "prism"].map((id) => {
		const dir = `front/src/designs/${id}`;
		const info = JSON.parse(readFileSync(`${dir}/design.json`, "utf8"));
		return [id, { name: info.name, tagline: info.tagline, bestFor: info.bestFor, ecommerce: info.ecommerce }];
	}),
);
const brief = process.argv.slice(2).join(" ");
const options = Object.entries(designs).map(([id, d]) => `- ${id}: ${d.name}. ${d.tagline} Suits: ${d.bestFor.join(", ")}.${d.ecommerce ? " Has a shop." : ""}`).join("\n");
for (const provider of PROVIDERS) {
	if (!keys[provider.name]) continue;
	const key = keys[provider.name];
	const started = Date.now();
	const response = await fetch(`${provider.baseUrl}/chat/completions`, {
	method: "POST",
	headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
	body: JSON.stringify({
		model: provider.model,
		max_tokens: 300,
		messages: [
			{ role: "system", content: 'You choose the design, and the creative direction within it, that best fit a business. Answer as JSON only: {"design":"<id>","direction":"<kind or null>"}. direction must be one of the kinds listed for that design, or null.' },
			{ role: "user", content: `Designs:\n${options}\n\nThe business, in the owner's words:\n${brief}\n\nWhich design fits best, and which direction within it? A business that sells products online needs a design with a shop.` },
		],
	}),
});
	const body = await response.json();
	const message = body.choices?.[0]?.message ?? {};
	// A reasoning model that spends its 20 tokens on reasoning returns no content: not an answer.
	const said = (message.content ?? "").trim().toLowerCase();
	if (!said) {
		console.log(`${provider.name}: no answer (${String(message.reasoning_content ?? "").slice(0, 120)})`);
		continue;
	}
	console.log(`${provider.name} ${Date.now() - started} ms, answer: "${said}" → ${Object.keys(designs).find((id) => said.includes(id)) ?? "none"}`);
	process.exit(0);
}
