/**
 * The live proof section — the vanilla port of `StudioLive.tsx`.
 *
 * The design pack server-renders the intro, the totals shell and an empty grid;
 * the island fetches the same public portfolio endpoint the original Worker
 * fetched, validates it exactly as the original did, and builds the cards. With
 * no portfolio it leaves the section as the header only — the honest empty
 * state — and logs the failure so a broken integration is not silently a studio
 * with no work.
 *
 * It is percentage-only, as the original was: crawl health, PageSpeed, the
 * search index and the share of accepted work that shipped. No client's traffic,
 * queries or revenue ever reaches this page.
 *
 * See `README.md` for the exact attributes and JSON shape.
 */

type Point = { date: string; value: number };
type Site = {
  key: string;
  name: string;
  domain: string;
  url: string;
  package: string;
  features: string[];
  state: "live" | "new";
  launchedAt?: string | null;
  health: { score: number | null; previous?: number | null; series: Point[]; measuredAt?: string | null } | null;
  speed: { score: number | null; series: Point[]; measuredAt?: string | null } | null;
  growth: { changePct: number | null; index: Point[]; windowDays?: number; measuredAt?: string | null } | null;
  fixes: { deliveredPct: number | null } | null;
};
type Portfolio = {
  totals: { sites: number; health: number | null; speed: number | null; fixes: number | null };
  sites: Site[];
};

type LiveLabels = Record<string, string>;
type LiveData = { endpoint?: string; note?: string; labels?: LiveLabels; packages?: Record<string, string> };

const PALETTE = { health: "#22e6f0", speed: "#9d8cff", growth: "#22e6f0", fixes: "#e8c98a" };

const isObject = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);
const isSeries = (value: unknown): value is Point[] =>
  Array.isArray(value) && value.every((point) => isObject(point) && typeof point.date === "string" && typeof point.value === "number");

/** Accept only a payload this section can render; a partial answer is no answer. */
function isPortfolio(value: unknown): value is Portfolio {
  if (!isObject(value) || !Array.isArray(value.sites) || !isObject(value.totals)) return false;
  return value.sites.every((site) => {
    if (!isObject(site)) return false;
    if (typeof site.key !== "string" || typeof site.name !== "string" || typeof site.domain !== "string") return false;
    if (typeof site.package !== "string" || !Array.isArray(site.features)) return false;
    if (site.state !== "live" && site.state !== "new") return false;
    if (site.health !== null && (!isObject(site.health) || !isSeries(site.health.series))) return false;
    if (site.speed !== null && (!isObject(site.speed) || !isSeries(site.speed.series))) return false;
    if (site.growth !== null && (!isObject(site.growth) || !isSeries(site.growth.index))) return false;
    return true;
  });
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  return node;
};

const signed = (value: number | null): string => (value == null ? "—" : `${value > 0 ? "+" : ""}${Math.round(value)}%`);
const pct = (value: number | null | undefined): string => (value == null ? "—" : `${Math.round(value)}%`);

function formatDay(value: string | null | undefined): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  /* The zone is explicit because this date is rendered twice: once in the
     Worker, once in the visitor's browser. Without it the two disagree by a
     day. */
  return new Intl.DateTimeFormat("en", { day: "numeric", month: "short", timeZone: "UTC" }).format(date);
}

/** The source's `Sparkline`, as an SVG string (all values are numbers). */
function sparkline(points: Point[], color: string, empty?: string): string {
  const width = 168;
  const height = 40;
  const pad = 3;
  const values = points.map((point) => point.value);
  const open = `<svg class="live-spark" viewBox="0 0 ${width} ${height}" aria-hidden="true">`;
  if (values.length === 0) {
    return (
      open +
      `<line x1="${pad}" y1="${height / 2}" x2="${width - pad}" y2="${height / 2}" stroke="${color}" stroke-opacity="0.35" stroke-width="1.5" stroke-dasharray="4 5" />` +
      (empty ? `<text x="${width / 2}" y="${height / 2 - 5}" text-anchor="middle" class="live-empty-label">${empty}</text>` : "") +
      "</svg>"
    );
  }
  if (values.length === 1) {
    return (
      open +
      `<line x1="${pad}" y1="${height / 2}" x2="${width - pad}" y2="${height / 2}" stroke="${color}" stroke-opacity="0.16" stroke-width="1.2" />` +
      `<circle cx="${width / 2}" cy="${height / 2}" r="3" fill="${color}" /></svg>`
    );
  }
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const step = (width - pad * 2) / (values.length - 1);
  const coords = values.map((value, index) => {
    const x = pad + index * step;
    const y = pad + (height - pad * 2) * (1 - (value - min) / span);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const last = coords[coords.length - 1]!.split(",");
  return (
    open +
    `<polyline points="${coords.join(" ")}" fill="none" stroke="${color}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />` +
    `<circle cx="${last[0]}" cy="${last[1]}" r="2.4" fill="${color}" /></svg>`
  );
}

function metric(label: string, value: string, series: Point[], color: string, empty?: string, note?: string): HTMLElement {
  const wrap = el("div", "live-metric");
  const head = el("div", "live-metric-head");
  const name = el("span", "live-label");
  name.textContent = label;
  const figure = el("b");
  figure.textContent = value;
  head.append(name, figure);
  const chart = el("div");
  chart.innerHTML = sparkline(series, color, empty);
  wrap.append(head, chart.firstElementChild!);
  if (note) {
    const noteEl = el("span", "live-metric-note");
    noteEl.textContent = note;
    wrap.append(noteEl);
  }
  return wrap;
}

function liveCard(site: Site, labels: LiveLabels, packages: Record<string, string>): HTMLElement {
  const growthPackage = site.features.includes("growth");
  const isNew = site.state === "new" || !site.health;
  const updated = formatDay(site.health?.measuredAt ?? site.speed?.measuredAt ?? null);

  const card = el("article", `live-card${growthPackage ? " is-growth" : ""}`);
  card.dataset.reveal = "";
  card.dataset.liveSite = site.key;

  const top = el("div", "live-card-top");
  const state = el("span", `live-state${isNew ? " is-new" : ""}`);
  state.append(el("i"));
  state.append(document.createTextNode(isNew ? labels.newSite : labels.live));
  const pkg = el("span", "live-package");
  pkg.textContent = packages[site.package] ?? site.package.replaceAll("_", " ");
  top.append(state, pkg);
  card.append(top);

  const title = el("h3");
  title.textContent = site.name;
  const domain = el("a", "live-domain");
  domain.href = site.url;
  domain.target = "_blank";
  domain.rel = "noreferrer";
  domain.textContent = `${site.domain} ↗`;
  card.append(title, domain);

  const metrics = el("div", "live-metrics");
  metrics.append(
    metric(labels.health, pct(site.health?.score), site.health?.series ?? [], PALETTE.health, isNew ? labels.newSite : undefined),
    metric(labels.speed, pct(site.speed?.score), site.speed?.series ?? [], PALETTE.speed, isNew ? labels.newSite : undefined),
  );
  if (growthPackage) {
    metrics.append(
      metric(
        labels.growth,
        site.growth?.changePct != null ? signed(site.growth.changePct) : labels.firstWindow,
        site.growth?.index ?? [],
        PALETTE.growth,
        labels.newSite,
        site.growth?.changePct != null ? labels.growthWindow : labels.sinceLaunch,
      ),
    );
  }
  card.append(metrics);

  if (growthPackage) {
    const fixes = el("div", "live-fixes");
    const head = el("div", "live-fixes-head");
    const name = el("span", "live-label");
    name.textContent = labels.fixes;
    const value = el("b");
    value.textContent = pct(site.fixes?.deliveredPct);
    head.append(name, value);
    const bar = el("div", "live-bar");
    bar.setAttribute("aria-hidden", "true");
    const fill = el("i");
    fill.style.width = `${Math.max(0, Math.min(100, site.fixes?.deliveredPct ?? 0))}%`;
    bar.append(fill);
    const note = el("span", "live-metric-note");
    note.textContent = labels.fixesNote;
    fixes.append(head, bar, note);
    card.append(fixes);
  } else {
    const upsell = el("p", "live-upsell");
    upsell.append(document.createTextNode(`${labels.noGrowth} `));
    const link = el("a");
    link.href = "#offers";
    link.textContent = `${labels.seePlans} ↗`;
    upsell.append(link);
    card.append(upsell);
  }

  const foot = el("div", "live-card-foot");
  const when = el("span");
  when.textContent = updated ? `${labels.updated} ${updated}` : labels.daily;
  const only = el("span");
  only.textContent = labels.percentOnly;
  foot.append(when, only);
  card.append(foot);

  return card;
}

export function mountLive(root: HTMLElement): void {
  let data: LiveData = {};
  const dataEl = root.querySelector<HTMLScriptElement>("[data-studio-live]");
  if (dataEl?.textContent) {
    try {
      data = JSON.parse(dataEl.textContent) as LiveData;
    } catch {
      data = {};
    }
  }
  const endpoint = (root.dataset.studioLiveSrc || data.endpoint || "").replace(/\/$/, "");
  if (!endpoint) return;
  const labels = data.labels ?? {};
  const packages = data.packages ?? {};
  const url = /\/public\/portfolio$/.test(endpoint) ? endpoint : `${endpoint}/public/portfolio`;

  const totals = [...root.querySelectorAll<HTMLElement>(".live-totals > div")];
  const grid = root.querySelector<HTMLElement>(".live-grid, [data-studio-live-grid]");
  const totalsBox = root.querySelector<HTMLElement>(".live-totals");

  const apply = (portfolio: Portfolio) => {
    const values = [String(portfolio.totals.sites), pct(portfolio.totals.health), pct(portfolio.totals.speed), pct(portfolio.totals.fixes)];
    totals.forEach((box, index) => {
      const figure = box.querySelector("b");
      if (figure) figure.textContent = values[index] ?? "—";
    });
    root.dataset.studioIslandState = "ready";
    if (!grid) return;
    const cards = portfolio.sites.map((site) => liveCard(site, labels, packages));
    grid.replaceChildren(...cards);
    /* The pack's reveal observer ran before the cards existed, so reveal them
       here with the same rule. */
    if (!("IntersectionObserver" in window)) cards.forEach((card) => card.classList.add("visible"));
    else {
      const observer = new IntersectionObserver(
        (entries) =>
          entries.forEach((entry) => {
            if (!entry.isIntersecting) return;
            entry.target.classList.add("visible");
            observer.unobserve(entry.target);
          }),
        { threshold: 0.08 },
      );
      cards.forEach((card) => observer.observe(card));
    }
  };

  const empty = () => {
    root.dataset.studioIslandState = "empty";
    /* "no portfolio is not a portfolio of zeros": leave the section as the
       header only, as the original did by rendering nothing. */
    if (totalsBox) totalsBox.style.display = "none";
  };

  fetch(url, { headers: { accept: "application/json" } })
    .then(async (response) => {
      if (!response.ok) throw new Error(`status ${response.status}`);
      const payload: unknown = await response.json();
      if (!isPortfolio(payload)) throw new Error("payload did not validate");
      if (payload.sites.length === 0) {
        empty();
        return;
      }
      apply(payload);
    })
    .catch((error) => {
      console.error("portfolio_unavailable", { url, message: error instanceof Error ? error.message : "unknown error" });
      empty();
    });
}
