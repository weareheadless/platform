/**
 * Astro sessions in the site's own R2 bucket.
 *
 * unstorage's R2 driver looks bindings up on the global object, where Workers do not put
 * them; this hands it the binding from the Worker's environment instead. One bucket per
 * site already exists for media, so sessions need no extra resource.
 */
import { env } from "cloudflare:workers";
import r2Driver from "unstorage/drivers/cloudflare-r2-binding";

export default function sessionDriver(config: { binding: string; base?: string }) {
	const binding = (env as unknown as Record<string, unknown>)[config.binding];
	if (!binding) throw new Error(`R2 binding ${config.binding} is missing on this Worker`);
	return r2Driver({ binding: binding as never, base: config.base });
}
