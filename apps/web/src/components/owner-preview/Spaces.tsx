"use client";

/**
 * Owner-preview spaces: Leads, Website, Analytics and Settings.
 *
 * `<Spaces page go data />` renders the space for `page` and nothing else (no shell, no nav):
 * the host shell owns layout and calls `go(page)` for every link. Pages this module answers:
 *
 *   leads, leads/<recordId>
 *   website[?p=<pageId>&device=phone], website/page/<pageId>, website/guide
 *   analytics[?days=7|28|90], analytics/query/<queryId>, analytics/coverage
 *   settings, settings/story, settings/services/<id>, settings/connections, settings/connections/<id>
 *
 * Any page may carry `from=<page>`; detail views return there. Links leave this module only to
 * today, marketing and marketing/* pages named in the data. Styles are in `spaces.css` (imported by
 * the host; classes are `ws-*`, colours from the shell's --ink/--muted/--accent/--panel/--line). No network and no writes: actions that
 * would change something explain what would happen and save nothing.
 */
import { SpacesAnalytics } from "./SpacesAnalytics";
import { SpacesLeads } from "./SpacesLeads";
import { SpacesSettings } from "./SpacesSettings";
import { Missing, parsePage } from "./SpacesShared";
import { SpacesWebsite } from "./SpacesWebsite";
import type { SpacesData } from "./SpacesShared";

export type {
  AnalyticsData,
  Connection,
  LeadRecord,
  LeadsData,
  SettingsData,
  SitePage,
  SpacesData,
  WebsiteData,
} from "./SpacesShared";

/** Pages whose first segment this module renders. */
export const SPACES_ROUTES = ["leads", "website", "analytics", "settings"] as const;

export function ownsPage(page: string): boolean {
  const [first] = parsePage(page).path;
  return (SPACES_ROUTES as readonly string[]).includes(first ?? "");
}

export function Spaces({ page, go, data }: { page: string; go: (page: string) => void; data: SpacesData }) {
  const { path, query } = parsePage(page);
  const props = { path, query, page, go, data };
  return (
    <div className="ws-root">
      {path[0] === "leads" ? <SpacesLeads key={path.join("/")} {...props} /> : null}
      {path[0] === "website" ? <SpacesWebsite key={page} {...props} /> : null}
      {path[0] === "analytics" ? <SpacesAnalytics key={path.join("/")} {...props} /> : null}
      {path[0] === "settings" ? <SpacesSettings key={path.join("/")} {...props} /> : null}
      {!ownsPage(page) ? (
        <section className="ws-space">
          <Missing title="This page is not part of these spaces" />
        </section>
      ) : null}
    </div>
  );
}
