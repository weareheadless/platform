import { createHash } from "node:crypto";
import { evidenceFor, roleLabel, type Review } from "@/lib/marketing-projection";
import { FeaturedFindingDisclosure } from "./FeaturedFindingDisclosure";
import { MkLink, viewHref, type MarketingContext } from "./MarketingParts";

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** The report supplies no finding ID. Use the same role and ordinal as the drill-down,
 * then fingerprint the investigation cycle, finding and its readable evidence. */
export function featuredFindingPreference(
  scope: { viewerId?: string; customerId: string; siteId: string },
  review: Review,
  report: NonNullable<Review["investigations"]>[number],
) {
  const finding = report.findings[0];
  if (!scope.viewerId || !finding) return null;
  const evidence = evidenceFor(review, review.investigationCycle, finding.sources);
  if (!evidence.length || evidence.some((line) => !line.label)) return null;
  return `ow-marketing-finding:v1:${digest([
    scope.viewerId, scope.customerId, scope.siteId, report.role, 1,
    review.investigationCycle, finding, evidence,
  ])}`;
}

export function FeaturedFinding({ ctx, review, viewerId, reviewLine }: {
  ctx: MarketingContext; review: Review | null; viewerId?: string; reviewLine: string;
}) {
  const report = review?.investigations?.find((report) => report.findings.length);
  const finding = report?.findings[0];
  if (!review || !report || !finding) {
    return <p className="mk-meta">{review ? "No specialist findings attached to this review." : reviewLine}</p>;
  }
  const storageKey = featuredFindingPreference({ viewerId, customerId: ctx.customerId, siteId: ctx.siteId }, review, report);
  const link = <MkLink href={`${viewHref(ctx, "investigations", { role: report.role })}#finding-1`}>Finding and evidence</MkLink>;
  return (
    <div className="mk-lane-record">
      <h3 className="mk-h3">{roleLabel(report.role)}</h3>
      {storageKey ? (
        <FeaturedFindingDisclosure key={storageKey} storageKey={storageKey} evidenceLink={link}>
          <p>{finding.observation}</p>
        </FeaturedFindingDisclosure>
      ) : <><p>{finding.observation}</p>{link}</>}
    </div>
  );
}
