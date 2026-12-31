import { saveIdeaNote } from "@/app/c/[customerId]/marketing/conversation/actions";

export function MarketingIdeaNote({ customerId, siteId, website, title }: {
  customerId: string; siteId: string; website: string; title: string;
}) {
  const subject = `About “${title}”\n`;
  if (subject.length >= 4000) return null;
  return (
    <details className="marketing-note">
      <summary>Leave a note on this idea</summary>
      <form action={saveIdeaNote.bind(null, customerId, siteId, crypto.randomUUID(), title)}>
        <label>Website
          <select name="siteId" required defaultValue="">
            <option value="" disabled>Confirm the website</option>
            <option value={siteId}>{website}</option>
          </select>
        </label>
        <label>Note for the marketing conversation
          <textarea name="body" required maxLength={4000 - subject.length} rows={4} placeholder="What should the team know?" />
        </label>
        <p>Saving adds this idea’s title and your note to the conversation. Team replies aren’t connected yet. This won’t approve work.</p>
        <button type="submit" className="marketing-action">Save note</button>
      </form>
    </details>
  );
}
