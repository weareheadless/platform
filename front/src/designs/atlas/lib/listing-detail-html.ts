/**
 * HTML for the level-3 listing detail. Dependency-free on purpose: the SSR page and the
 * browser controller import this same renderer, and the client must not pull in the model.
 */
import type { ListingDetail } from "./listing-detail";

const esc = (value: unknown): string =>
	String(value ?? "")
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");

export type DetailStrings = {
	back: string;
	kicker: string;
	gallery: string;
	noPhotos: string;
	noPhotosNote: string;
	overview: string;
	brief: string;
	verdict: string;
	rating: string;
	price: string;
	range: string;
	from: string;
	priceList: string;
	freshness: string;
	asOf: string;
	updated: string;
	facts: string;
	amenities: string;
	history: string;
	full: string;
	precision: string;
	notices?: string;
	photoWord: string;
	compareAdd: string;
	compareIn: string;
	outsideWorld: string;
};

/**
 * One compare picker, two shapes: a 34 px row under the desktop detail bar and a 40 px
 * control under the phone price line. Both carry the same hook, so the client syncs one
 * state and CSS shows the control that belongs to the current lane. `order` is the pick's
 * position in the compare set (1–4), not a count; null means "not picked".
 */
export function renderCompareAdd(detail: { slug: string }, s: DetailStrings, order: number | null): string {
	const on = order != null;
	const label = on ? `${s.compareIn} ✓ ${order}` : s.compareAdd;
	const state = on ? ` class="pd__add on"` : ` class="pd__add"`;
	const pressed = on ? "true" : "false";
	const mark = on ? "✓" : "";
	return `<div class="pd__addrow" data-compare-addrow>
		<button${state} type="button" data-compare-add="${esc(detail.slug)}" aria-pressed="${pressed}"><b aria-hidden="true">${mark}</b><em data-compare-add-label>${esc(label)}</em></button>
	</div>`;
}

export function renderCompareAddPhone(detail: { slug: string }, s: DetailStrings, order: number | null): string {
	const on = order != null;
	const label = on ? `${s.compareIn} ✓ ${order}` : s.compareAdd;
	const state = on ? ` class="p-add on"` : ` class="p-add"`;
	const pressed = on ? "true" : "false";
	const mark = on ? "✓" : "";
	return `<button${state} type="button" data-compare-add="${esc(detail.slug)}" aria-pressed="${pressed}"><b aria-hidden="true">${mark}</b><span data-compare-add-label>${esc(label)}</span><em data-compare-pick>${on ? `Pick ${order}` : ""}</em></button>`;
}

/**
 * The gallery: real images only. `cover` is the hero; the rest of `gallery` is a swipeable
 * strip of thumbnails that keep their own aspect ratio; every image opens the lightbox.
 * A listing without media gets a plain "no photos published yet" state.
 */
function galleryHtml(detail: ListingDetail, s: DetailStrings): string {
	if (!detail.photos.length) {
		return `<section class="ld__gallery ld__gallery--empty" data-detail-gallery data-photo-count="0" aria-label="${esc(s.gallery)}">
			<p class="ld__empty-title">${esc(s.noPhotos)}</p>
			<p class="ld__empty-note ca-mono">${esc(s.noPhotosNote)}</p>
		</section>`;
	}
	const total = detail.photos.length;
	const label = (photo: ListingDetail["photos"][number], index: number) => `${s.photoWord} ${index + 1} / ${total}: ${photo.alt}`;
	// The selected listing's photos load eagerly (they are the point of the panel); the lead photo
	// also gets fetch priority. width/height are the photo's own, so the box keeps its real ratio.
	const img = (photo: ListingDetail["photos"][number], priority: boolean, sizes: string) =>
		`<img src="${esc(photo.src)}"${photo.srcset ? ` srcset="${esc(photo.srcset)}" sizes="${esc(sizes)}"` : ""} ${photo.width && photo.height ? `width="${photo.width}" height="${photo.height}" ` : ""}alt="${esc(photo.alt)}" loading="eager"${priority ? ' fetchpriority="high"' : ""} decoding="async" />`;
	const hero = detail.photos[0];
	const rest = detail.photos.slice(1);
	return `<section class="ld__gallery${total === 1 ? " ld__gallery--single" : ""}" data-detail-gallery data-photo-count="${total}" aria-label="${esc(s.gallery)}">
		<figure class="ld__hero" data-detail-hero${hero.width && hero.height ? ` style="--ld-ratio:${(hero.width / hero.height).toFixed(4)}"` : ""}>
			<button class="ld__photo-btn" type="button" data-lightbox-open="0" aria-label="${esc(label(hero, 0))}">${img(hero, true, "(min-width: 1024px) 352px, calc(100vw - 2rem)")}</button>
			${hero.caption ? `<figcaption class="ld__caption ca-mono">${esc(hero.caption)}</figcaption>` : ""}
		</figure>
		${rest.length ? `<div class="ld__thumbs" data-detail-strip>${rest
			.map(
				(photo, i) => `<button class="ld__thumb" type="button" data-detail-photo data-lightbox-open="${i + 1}" ${photo.width && photo.height ? `style="--ld-ratio:${(photo.width / photo.height).toFixed(4)}" ` : ""}aria-label="${esc(label(photo, i + 1))}">${img(photo, false, "160px")}</button>`,
			)
			.join("")}</div>` : ""}
		<p class="ld__count ca-mono">${total} ${esc(s.photoWord)}</p>
	</section>`;
}

export function renderListingDetail(detail: ListingDetail, s: DetailStrings, compareOrder: number | null = null): string {
	const p = detail.price;
	const priceLine = p.display
		? `<strong class="ld__price ca-num" data-detail-price>${p.isFrom ? `<span class="ld__from">${esc(s.from)}</span> ` : ""}${esc(p.display)}</strong>`
		: `<strong class="ld__price ld__price--none" data-detail-price>${esc(p.stateLabel)}</strong>`;
	const priceRows: [string, string][] = [];
	if (p.range) priceRows.push([s.range, p.range]);
	if (p.perArea) priceRows.push([p.perArea.label, p.perArea.value + (p.perArea.note ? ` · ${p.perArea.note}` : "")]);
	priceRows.push([s.freshness, p.stateLabel]);
	if (p.sheetDate) priceRows.push([s.priceList, p.sheetDate]);
	if (p.freshnessAsOf) priceRows.push([`${s.freshness} ${s.asOf.toLowerCase()}`, p.freshnessAsOf]);
	if (p.updatedAt) priceRows.push([s.updated, p.updatedAt]);
	const prose = (label: string, text: string | null, key: string) =>
		text ? `<section class="ld__block" data-detail-${key}><h3 class="ld__h ca-mono">${esc(label)}</h3><p class="ld__prose">${esc(text)}</p></section>` : "";
	const history = detail.history
		? `<section class="ld__block" data-detail-history>
			<h3 class="ld__h ca-mono">${esc(s.history)}</h3>
			${detail.history.points.length ? `<ul class="ld__rows" role="list">${detail.history.points.map((point) => `<li><span class="ca-mono">${esc(point.date)}</span><span class="ca-num">${esc(point.value)}</span></li>`).join("")}</ul>` : ""}
			${detail.history.deltas.map((line) => `<p class="ld__note ca-mono">${esc(line)}</p>`).join("")}
			${detail.history.note ? `<p class="ld__note ca-mono">${esc(detail.history.note)}</p>` : ""}
		</section>`
		: "";
	return `<article class="ld" data-listing-detail data-detail-slug="${esc(detail.slug)}" aria-labelledby="ld-title">
	<div class="ld__bar">
		<a class="ld__back ca-mono" href="${esc(detail.hrefs.back)}" data-detail-back><span aria-hidden="true">←</span> ${esc(s.back)}</a>
		<a class="ld__open ca-mono" href="${esc(detail.hrefs.detail)}" data-detail-link data-detail-slug="${esc(detail.slug)}">${esc(s.full)} <span aria-hidden="true">↗</span></a>
	</div>
	${renderCompareAdd(detail, s, compareOrder)}
	${detail.photos.length ? galleryHtml(detail, s) : ""}
	<header class="ld__head" data-detail-head>
		<p class="ld__kicker ca-mono">${esc(s.kicker)}</p>
		<h2 class="ld__title" id="ld-title" tabindex="-1">${esc(detail.title)}</h2>
		<div class="ld__priceline">${priceLine}<span class="ld__state ca-mono" data-detail-state="${esc(p.state)}">${esc(p.stateLabel)}</span></div>
	</header>
	${renderCompareAddPhone(detail, s, compareOrder)}
	${detail.outsideWorld ? `<p class="ld__note ld__outside ce__warn ca-mono" data-detail-outside>${esc(s.outsideWorld)}</p>` : ""}
	${p.source ? `<p class="ld__note ca-mono">${esc(p.source)}</p>` : ""}
	${p.secondary ? `<p class="ld__note ca-mono">${esc(p.secondary)}</p>` : ""}
	${detail.photos.length ? "" : galleryHtml(detail, s)}
	<section class="ld__block" data-detail-price-panel>
		<h3 class="ld__h ca-mono">${esc(s.price)}</h3>
		<dl class="ld__dl">${priceRows.map(([label, value]) => `<div><dt class="ca-mono">${esc(label)}</dt><dd class="ca-num">${esc(value)}</dd></div>`).join("")}</dl>
	</section>
	${detail.facts.length ? `<section class="ld__block" data-detail-facts-block>
		<h3 class="ld__h ca-mono">${esc(s.facts)}</h3>
		<dl class="ld__dl" data-detail-facts>${detail.facts.map((fact) => `<div data-fact="${esc(fact.key)}"><dt class="ca-mono">${esc(fact.label)}</dt><dd>${esc(fact.value)}${fact.note ? ` <span class="ld__sub ca-mono">${esc(fact.note)}</span>` : ""}</dd></div>`).join("")}</dl>
	</section>` : ""}
	${detail.summary.length ? `<section class="ld__block" data-detail-summary><h3 class="ld__h ca-mono">${esc(s.overview)}</h3>${detail.summary.map((para) => `<p class="ld__prose">${esc(para)}</p>`).join("")}</section>` : ""}
	${prose(s.brief, detail.brief, "brief")}
	${detail.verdict ? `<section class="ld__block" data-detail-verdict><h3 class="ld__h ca-mono">${esc(s.verdict)}${detail.rating ? ` · ${esc(detail.rating)}` : ""}</h3><p class="ld__prose">${esc(detail.verdict)}</p></section>` : detail.rating ? prose(s.rating, detail.rating, "rating") : ""}
	${detail.amenities.length ? `<section class="ld__block" data-detail-amenities><h3 class="ld__h ca-mono">${esc(s.amenities)}</h3><ul class="ld__chips" role="list">${detail.amenities.map((amenity) => `<li>${esc(amenity)}</li>`).join("")}</ul></section>` : ""}
	${(detail.notices ?? []).length ? `<section class="ld__block" data-detail-notices><h3 class="ld__h ca-mono">${esc(s.notices ?? (s.facts === "Facts" ? "Notices" : "Avisos"))}</h3><ul class="ld__rows" role="list">${(detail.notices ?? []).map((notice) => `<li>${esc(notice)}</li>`).join("")}</ul></section>` : ""}
	${history}
	<p class="ld__note ld__precision ca-mono" data-location-precision="${esc(detail.locationPrecision ?? "unknown")}">${esc(detail.precision ?? s.precision)}</p>
</article>`;
}
