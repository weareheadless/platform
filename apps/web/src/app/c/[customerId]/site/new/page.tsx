import { requireAccess } from "@/lib/auth";
import { db } from "@/lib/db";
import { IntakeChat } from "@/components/intake-chat";
import { FIRST_QUESTION } from "@/lib/intake";
import { addIntakeMessage, createProfile, readDraft, readIntake } from "@/lib/profile";
import { readDesigns } from "@/lib/sites";

/**
 * Making a site starts with a conversation about the business, not a form.
 *
 * Everything the owner says here becomes their record: the first build reads it as a brief, and
 * the SEO lane and the webmaster work from the same description afterwards. A draft is made on
 * the first visit and greeted once, so a reload continues where it was.
 */
export default async function NewSitePage({
  params,
  searchParams,
}: {
  params: Promise<{ customerId: string }>;
  searchParams: Promise<{ notice?: string }>;
}) {
  const { customerId } = await params;
  await requireAccess(customerId);
  if (customerId === "all") {
    return <p className="empty big">Choose a customer at the top to make a site.</p>;
  }
  const query = await searchParams;
  const database = await db();

  let profile = await readDraft(database, customerId);
  if (!profile) {
    profile = await createProfile(database, customerId);
    await addIntakeMessage(database, profile.id, "assistant", FIRST_QUESTION);
  }
  const messages = await readIntake(database, profile.id);

  return (
    <IntakeChat
      customerId={customerId}
      designs={await readDesigns().catch(() => ({}))}
      profile={profile}
      messages={messages.length ? messages : [{ id: "first", role: "assistant", body: FIRST_QUESTION, created_at: profile.created_at }]}
      notice={query.notice}
    />
  );
}
