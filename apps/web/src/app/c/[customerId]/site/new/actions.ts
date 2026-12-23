"use server";

/**
 * The intake: what the owner tells us before their site is built, and the site that is made from
 * it.
 *
 * The conversation is stored message by message, so a reload continues where it was. The profile
 * it fills is the app's record of the business: the first build reads it as a brief, the SEO lane
 * is given a projection of it, and the owner can change it later without being asked again.
 */
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { requireAccess } from "@/lib/auth";
import { syncProfile } from "@/lib/context-sync";
import { db } from "@/lib/db";
import { FIRST_QUESTION, MESSAGE_LIMIT, NOTHING_YET, extractProfile, isDump, nextIntakeTurn, recordFrom, tooLongNote } from "@/lib/intake";
import { storeOwnerPhoto } from "@/lib/owner-media";
import {
  addIntakeMessage,
  briefFrom,
  createProfile,
  readDraft,
  readIntake,
  readProfileById,
  saveProfile,
  type BusinessProfile,
} from "@/lib/profile";
import { mayCreateFreeSite, newSiteId, readDesigns, startSiteCreation } from "@/lib/sites";
import { enqueueSiteJob } from "@/lib/site-jobs";

const intakePath = (customerId: string) => `/c/${customerId}/site/new`;
const clean = (formData: FormData, name: string, max: number) => String(formData.get(name) ?? "").trim().slice(0, max);

/** The draft this account is answering, made on first visit and greeted once. */
async function draftFor(customerId: string): Promise<BusinessProfile> {
  const database = await db();
  const existing = await readDraft(database, customerId);
  if (existing) return existing;
  const created = await createProfile(database, customerId);
  await addIntakeMessage(database, created.id, "assistant", FIRST_QUESTION);
  return created;
}

export async function intakeReplyAction(customerId: string, formData: FormData): Promise<void> {
  await requireAccess(customerId);
  const raw = String(formData.get("message") ?? "").trim();
  if (!raw) return;
  const database = await db();
  const profile = await draftFor(customerId);
  // A message is what they wrote. Cutting it at a short limit is how an owner's points disappear
  // between the box and the record; past the limit the rest is asked for in a second message.
  await addIntakeMessage(database, profile.id, "owner", raw.slice(0, MESSAGE_LIMIT));

  // A long answer is a dump of the business rather than one reply to one question: the record is
  // read out of it now, so the next thing asked is about what is still missing instead of asking
  // again for what they just wrote. Their words are stored either way, so a model failure loses
  // nothing.
  let current = profile;
  const dumped = isDump(raw);
  if (dumped) current = (await writeExtracted(database, profile.id)) ?? profile;

  const messages = await readIntake(database, profile.id);
  const turn = await nextIntakeTurn(messages, current);
  const reply = raw.length > MESSAGE_LIMIT ? `${turn.reply}\n\n${tooLongNote(MESSAGE_LIMIT)}` : turn.reply;
  await addIntakeMessage(database, profile.id, "assistant", reply);

  // The record is written when the conversation is done — or whenever the owner says they are:
  // a half-finished intake still has everything they gave, and the site can be built from it.
  // A dump that just wrote the record is not read a second time for the same words.
  if (turn.done && !dumped) await writeExtracted(database, profile.id);
  revalidatePath(intakePath(customerId));
}

/** "That's everything" — read the record out of what they have already told us. */
export async function intakeFinishAction(customerId: string): Promise<void> {
  await requireAccess(customerId);
  const database = await db();
  const profile = await draftFor(customerId);
  const written = await writeExtracted(database, profile.id);
  if (!written?.brief) {
    // Nothing was said yet. This is not a model that could not read their words: there were no
    // words, and saying so is the only honest answer.
    await addIntakeMessage(database, profile.id, "assistant", NOTHING_YET);
  }
  revalidatePath(intakePath(customerId));
}

/**
 * The record, read out of what the owner has said.
 *
 * Returns the profile as it now stands, or null when there is nothing to read. The owner's own
 * words are always a sufficient brief: when the model cannot shape them, the words are kept as the
 * brief rather than reported as unreadable. The profile is never called ready without a brief, so
 * a "ready" record is always one the site can be built from.
 */
async function writeExtracted(
  database: Awaited<ReturnType<typeof db>>,
  profileId: string,
): Promise<BusinessProfile | null> {
  const messages = await readIntake(database, profileId);
  const said = messages
    .filter((message) => message.role === "owner")
    .map((message) => message.body)
    .join("\n\n")
    .trim();
  if (!said) return null;
  const extracted = await extractProfile(messages);
  const { patch, brief } = recordFrom(extracted, said);
  return saveProfile(database, profileId, { ...patch, brief, status: "ready" });
}

/** One or more photos, stored now and put into the site's own media when it is made. */
export async function intakePhotoAction(customerId: string, formData: FormData): Promise<void> {
  await requireAccess(customerId);
  const database = await db();
  const profile = await draftFor(customerId);
  const files = formData.getAll("photo").filter((entry): entry is File => entry instanceof File && entry.size > 0);
  const alt = clean(formData, "alt", 300) || null;
  const added = [];
  for (const file of files.slice(0, 6)) {
    try {
      added.push(await storeOwnerPhoto(profile.id, file, alt));
    } catch (error) {
      await addIntakeMessage(database, profile.id, "assistant", error instanceof Error ? error.message : "I could not take that photo.");
    }
  }
  if (added.length) {
    await saveProfile(database, profile.id, { photos: [...profile.photos, ...added] });
    await addIntakeMessage(
      database,
      profile.id,
      "assistant",
      `Got ${added.length === 1 ? "the photo" : `${added.length} photos`} — they go on the site where they fit, before any stock photo.`,
    );
  }
  revalidatePath(intakePath(customerId));
}

export async function intakeRemovePhotoAction(customerId: string, profileId: string, key: string): Promise<void> {
  await requireAccess(customerId);
  const database = await db();
  const profile = await readProfileById(database, profileId);
  if (!profile || profile.customer_id !== customerId) return;
  const photo = profile.photos.find((entry) => entry.key === key);
  if (!photo) return;
  const { deleteOwnerPhoto } = await import("@/lib/owner-media");
  await deleteOwnerPhoto(photo);
  await saveProfile(database, profile.id, { photos: profile.photos.filter((entry) => entry.key !== key) });
  revalidatePath(intakePath(customerId));
}

/**
 * Make the site from the record. The brief is written from the profile, the design is picked
 * from it as before, and the site's creation goes on the queue.
 */
export async function createSiteFromProfileAction(customerId: string, formData: FormData): Promise<void> {
  const session = await requireAccess(customerId);
  const database = await db();
  const profile = await readDraft(database, customerId);
  if (!profile) redirect(intakePath(customerId));
  if (!(await mayCreateFreeSite(database, customerId, session.role === "operator"))) {
    redirect(`${intakePath(customerId)}?notice=free-limit`);
  }
  const name = profile.name?.trim() || "My site";
  const siteId = await newSiteId(database, name);
  const requestedDesign = String(formData.get("design") ?? "");
  const designs = await readDesigns();
  const design = Object.hasOwn(designs, requestedDesign) ? requestedDesign : "auto";
  await startSiteCreation(customerId, siteId, name, briefFrom(profile), design);
  const attached = await saveProfile(database, profile.id, { site_id: siteId, status: "ready" });
  // The SEO lane gets the owner's words the moment the site exists; a failure is recorded on the
  // profile and shown in Settings, never silently dropped.
  if (attached) await syncProfile(database, customerId, attached);
  // The build waits for the site to exist; the page's own start does that too, and the job claims
  // the brief, so whichever gets there first runs it and the other does nothing.
  await enqueueSiteJob({ kind: "site-create", siteId });
  redirect(`/c/${customerId}/site/${siteId}`);
}
