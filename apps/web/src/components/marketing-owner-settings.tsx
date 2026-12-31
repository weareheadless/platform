import { designateMarketingOwnerAction, revokeMarketingOwnerAction } from "@/app/c/[customerId]/settings/actions";
import type { MarketingOwnerDesignation, OrganizationMember } from "@/lib/marketing-owner";

const RESULTS: Record<string, string> = {
  designated: "Marketing owner designated.",
  unchanged: "That person is already the marketing owner.",
  revoked: "Marketing owner removed. Marketing is read-only until someone is designated.",
  refused: "Only an admin of this business can change the marketing owner.",
  "not-member": "That person is not a current member of this business.",
  conflict: "The marketing owner changed while this page was open. Check the current owner and try again.",
  stale: "That designation is no longer current.",
};

/**
 * Settings: who may make this business's marketing decisions. Admins designate one current member;
 * the designated person may step down. Everyone else sees the state read-only.
 */
export function MarketingOwnerSettings({ customerId, returnSite, designation, members, canDesignate, isOwner, result }: {
  customerId: string;
  returnSite?: string;
  designation: MarketingOwnerDesignation | null;
  /** The organisation's current members, for an admin; null when not shown or not available. */
  members: OrganizationMember[] | null;
  canDesignate: boolean;
  isOwner: boolean;
  result: string | null;
}) {
  const ownerName = designation
    ? members?.find((member) => member.userId === designation.userId)?.name ?? (isOwner ? "You" : "A member of this business")
    : null;
  const message = result ? RESULTS[result] ?? null : null;
  const selection = returnSite !== undefined ? <input type="hidden" name="siteId" value={returnSite} /> : null;
  return (
    <section id="marketing-owner" className="ws-card" aria-labelledby="ws-marketing-owner-title">
      <p className="ws-eyebrow">Marketing</p>
      <h2 id="ws-marketing-owner-title" className="ws-h3">Marketing owner</h2>
      <p className="ws-muted ws-small">
        One person of this business answers the marketing team and confirms what it may rely on. Being an admin does not
        make someone the owner; an admin designates them here. Without an owner, Marketing is read-only.
      </p>
      {message ? <p role="status" className="ws-small">{message}</p> : null}
      {designation ? (
        <p>
          <b>{ownerName}</b>{" "}
          <span className="ws-muted ws-small">since {designation.designatedAt.slice(0, 10)}</span>
        </p>
      ) : (
        <p className="ws-empty">No marketing owner is designated.</p>
      )}
      {canDesignate && members ? (
        <form action={designateMarketingOwnerAction.bind(null, customerId, designation?.id ?? null)} className="ws-actions">
          {selection}
          <label>
            <span className="ws-small">Designate</span>{" "}
            <select name="userId" defaultValue={designation?.userId ?? ""} required>
              <option value="" disabled>Choose a member</option>
              {members.map((member) => (
                <option key={member.userId} value={member.userId}>{member.name}</option>
              ))}
            </select>
          </label>
          <button type="submit" className="ws-ghost">{designation ? "Change owner" : "Designate owner"}</button>
        </form>
      ) : canDesignate ? (
        <p className="ws-muted ws-small">The member list could not be read right now. Try again shortly.</p>
      ) : null}
      {designation && (canDesignate || isOwner) ? (
        <form action={revokeMarketingOwnerAction.bind(null, customerId, designation.id)} className="ws-actions">
          {selection}
          <button type="submit" className="ws-ghost">{isOwner && !canDesignate ? "Step down as marketing owner" : "Remove marketing owner"}</button>
        </form>
      ) : null}
    </section>
  );
}
