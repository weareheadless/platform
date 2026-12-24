// Which design does the picker choose for a brief? Costs one model call.
//   node apps/web/scripts/pick-design-test.mjs "<brief>"
// Uses the AI Gateway (one token, provider keys are in the gateway), same as the Worker.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

const gatewayEnv = readFileSync("/SOCIAL/configs/ai-gateway.env", "utf8");
function fromEnv(text, name) {
	return (text.match(new RegExp(`^${name}=(.*)$`, "m"))?.[1] ?? "").replace(/["']/g, "").trim();
}
const GATEWAY_URL = fromEnv(gatewayEnv, "AI_GATEWAY_URL").replace(/\/+$/, "");
const GATEWAY_TOKEN = fromEnv(gatewayEnv, "AI_GATEWAY_TOKEN");
// Same order as the app's chain (apps/web/src/lib/llm.ts): OPENCODE, COMMANDCODE, OPENROUTER.
const PROVIDERS = [
	{ name: "OPENCODE", gatewayModel: "custom-opencode-go/deepseek-v4.1-flash" },
	{ name: "COMMANDCODE", gatewayModel: "custom-commandcode/deepseek/deepseek-v4.1-flash" },
	{ name: "OPENROUTER", gatewayModel: "openrouter/deepseek/deepseek-v4.1-flash" },
];
if (!GATEWAY_URL || !GATEWAY_TOKEN) {
	console.error("AI_GATEWAY_URL and AI_GATEWAY_TOKEN are required in /SOCIAL/configs/ai-gateway.env");
	process.exit(1);
}

const designs = Object.fromEntries(
	["atelier", "volt", "hearth", "meridian", "prism"].map((id) => {
		const dir = `front/src/designs/${id}`;
		const info = JSON.parse(readFileSync(`${dir}/design.json`, "utf8"));
		return [id, { name: info.name, tagline: info.tagline, bestFor: info.bestFor, ecommerce: info.ecommerce }];
	}),
);
const brief = process.argv.slice(2).join(" ");
const options = Object.entries(designs).map(([id, d]) => `- ${id}: ${d.name}. ${d.tagline} Suits: ${d.bestFor.join(", ")}.${d.ecommerce ? " Has a shop." : ""}`).join("\n");
function assembleSse(text) {
	let content = "";
	let finishReason = null;
	let done = false;
	for (const event of text.replace(/\r\n/g, "\n").split("\n\n")) {
		const data = event.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).filter(Boolean).join("\n");
		if (!data) continue;
		if (data === "[DONE]") { done = true; break; }
		const parsed = JSON.parse(data);
		if (parsed.error) throw new Error(String(parsed.error.message ?? parsed.error));
		const choice = parsed.choices?.[0];
		if (!choice) continue;
		if (typeof choice.delta?.content === "string") content += choice.delta.content;
		if (choice.finish_reason !== undefined && choice.finish_reason !== null) finishReason = choice.finish_reason;
	}
	if (!done && finishReason === null) throw new Error("stream ended before completion");
	return content;
}
for (const provider of PROVIDERS) {
	const started = Date.now();
	const response = await fetch(`${GATEWAY_URL}/compat/chat/completions`, {
		method: "POST",
		headers: {
			"cf-aig-authorization": `Bearer ${GATEWAY_TOKEN}`,
			"cf-aig-collect-log": "false",
			"cf-aig-request-timeout": "1800000",
			"content-type": "application/json",
			"user-agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
			...(provider.name === "OPENCODE" ? { "x-opencode-session": `pick-design-${Date.now()}` } : {}),
			...(provider.name === "COMMANDCODE" ? { "commandcode-session-id": `wah-${randomUUID().replace(/-/g, "")}` } : {}),
		},
		body: JSON.stringify({
			model: provider.gatewayModel,
			stream: true,
			max_tokens: 300,
			messages: [
				{ role: "system", content: 'You choose the design, and the creative direction within it, that best fit a business. Answer as JSON only: {"design":"<id>","direction":"<kind or null>"}. direction must be one of the kinds listed for that design, or null.' },
				{ role: "user", content: `Designs:\n${options}\n\nThe business, in the owner's words:\n${brief}\n\nWhich design fits best, and which direction within it? A business that sells products online needs a design with a shop.` },
			],
		}),
	});
	if (!response.ok) {
		console.log(`${provider.name}: ${response.status} ${(await response.text()).slice(0, 160)}`);
		continue;
	}
	const said = assembleSse(await response.text()).trim().toLowerCase();
	if (!said) {
		console.log(`${provider.name}: no answer`);
		continue;
	}
	console.log(`${provider.name} ${Date.now() - started} ms, answer: "${said}" → ${Object.keys(designs).find((id) => said.includes(id)) ?? "none"}`);
	process.exit(0);
}
