/**
 * For tests that mock the database: turn a binding-shaped fixture into the provisioning steps
 * `readCrawlseoRefs` reads. A `crawlseo_project` or `crawlseo_site` row means the project step is
 * done; a `crawlseo_site` row noted `site:<id>` is that site's registered step.
 *
 * Use inside a `vi.mock("@/lib/crawlseo-refs", ...)` factory with the module's own
 * `crawlseoRefsFrom`, so this file never imports the module it helps to mock.
 */
type BindingLike = { system: string; value?: string; note?: string | null };

export function stepsFromBindings(bindings: BindingLike[] | null | undefined): { step: string; state: string }[] {
  const rows = bindings ?? [];
  const steps: { step: string; state: string }[] = [];
  if (rows.some((row) => row.system === "crawlseo_project" || row.system === "crawlseo_site")) {
    steps.push({ step: "crawlseo_project", state: "done" });
  }
  for (const row of rows) {
    if (row.system === "crawlseo_site" && row.note?.startsWith("site:")) steps.push({ step: `crawlseo_site:${row.note.slice(5)}`, state: "done" });
  }
  return steps;
}
