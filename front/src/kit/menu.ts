/**
 * Which menu items and footer columns may be drawn.
 *
 * A menu item is only drawn when its link actually goes somewhere the owner gave us. The
 * rule for a missing fact is the same one the recipes state for a contact field: with no
 * fact the element disappears. A contact link carries its fact in the URL itself, so a
 * `tel:` with no number, a `mailto:` with no address, an `sms:`/`wa.me` link with no
 * number, and an empty URL or a bare `#` placeholder (what the starter content uses when
 * a link is not known) are not links: nothing is drawn for them. A column left with no
 * links is not drawn either, heading included.
 *
 * This is a fact about the URL only. It never reads a label: a menu item called "Call us"
 * is not hidden because of its name, and one with a real number is kept whatever it says.
 */

export type MenuLink = { label: string; url: string; target?: string | null };
export type MenuColumn = { heading?: string | null; items: MenuLink[] };

/** A number a device can dial: at least one digit in the scheme's value. */
const DIALABLE = /\d/;
const SCHEME = /^([a-z][a-z0-9+.-]*):/i;
/** WhatsApp links are ordinary https URLs, so they are recognised by their host. */
const WHATSAPP = /^(?:https?:\/\/)(?:wa\.me|api\.whatsapp\.com|web\.whatsapp\.com)(\/|$)/i;

/** The part of a URL's value a contact scheme must fill: before any query or fragment. */
function valueOf(url: string, start: number): string {
	return url.slice(start).split(/[?#]/)[0]!.trim();
}

function hasMailAddress(url: string, start: number): boolean {
	const address = valueOf(url, start);
	// `mailto:?subject=…` names no recipient; an address needs a local part and a domain.
	return /^[^@\s]+@[^@\s]+$/.test(address);
}

function hasPhoneNumber(url: string, start: number): boolean {
	return DIALABLE.test(valueOf(url, start));
}

function hasWhatsAppNumber(url: string): boolean {
	// https://wa.me/<number> — the number is the first path segment.
	const first = url.replace(WHATSAPP, "").split(/[/?#]/)[0]!;
	return DIALABLE.test(first);
}

/**
 * True when a menu link goes somewhere worth drawing: a path, a fragment other than a
 * bare `#`, or a contact scheme that carries its value.
 */
export function isLinkableUrl(url: string | null | undefined): boolean {
	const value = (url ?? "").trim();
	if (!value || value === "#") return false;
	const scheme = SCHEME.exec(value);
	if (!scheme) return true;
	const start = scheme[0].length;
	switch (scheme[1]!.toLowerCase()) {
		case "tel":
		case "callto":
		case "sms":
			return hasPhoneNumber(value, start);
		case "mailto":
			return hasMailAddress(value, start);
		default:
			return !WHATSAPP.test(value) || hasWhatsAppNumber(value);
	}
}

/** The menu items that are links, in their original order. */
export function linkableItems<T extends MenuLink>(items: readonly T[] | null | undefined): T[] {
	return (items ?? []).filter((item) => isLinkableUrl(item.url));
}

/** The columns that still hold a link, each with only its link items; headings follow. */
export function linkableColumns<T extends MenuColumn>(columns: readonly T[] | null | undefined): T[] {
	return (columns ?? [])
		.map((column) => ({ ...column, items: linkableItems(column.items) }))
		.filter((column) => column.items.length > 0);
}
