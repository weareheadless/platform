/**
 * Test doubles for the two injected boundaries and the one destination seam.
 *
 * These are not product code: no real Editorial, provider or Wix call is made anywhere in this
 * slice. The CMS double implements create, update and read-back; the second double is a
 * destination that needs setup, so the "missing destination" path is exercised as a visible hold.
 */
import type {
  DestinationAdapter,
  DestinationArtifact,
  DestinationCapabilities,
  DestinationReadResult,
  DestinationResolve,
  DestinationTarget,
  DestinationWriteInput,
  DestinationWriteResult,
} from "@/lib/content-destinations";
import type { ContentJobDeps, EditorialClient, EditorialGeneration, EvidenceManifest, EvidenceProviderClient, ManifestResult } from "@/lib/content-jobs";
import type { ContentJobMapping, MappingResult } from "@/lib/content-job-mapping";

export type FakeEntry = {
  id: string;
  collection: string;
  revision: string;
  live: boolean;
  url: string | null;
  fields: Record<string, string>;
};

const CAPABILITIES: DestinationCapabilities = {
  draft: true,
  update: true,
  publish: true,
  readback: true,
  revalidate: false,
  rollback: false,
};

/** A CMS-shaped destination: create, update, publish and read back, with base-revision checks. */
export class CmsDestination implements DestinationAdapter {
  readonly name = "fake-cms";
  readonly entries = new Map<string, FakeEntry>();
  readonly writes: DestinationWriteInput[] = [];
  readonly written = new Map<string, DestinationWriteResult>();
  writeCalls = 0;
  readCalls = 0;
  readFailures = 0;
  failNextWrite = false;
  setupRequired = false;
  schemaUnsupported = false;
  /** A destination with no unpublished surface: the decision's `draft: false` case. */
  draftCapability = true;
  /** A destination that can hold drafts but cannot publish them (a platform EmDash site). */
  publishCapability = true;
  /** Locales this destination has no slot for: a write that would omit one is refused. */
  unmappedLocales: string[] = [];
  private counter = 0;

  capabilities(): DestinationCapabilities {
    return { ...CAPABILITIES, draft: this.draftCapability, publish: this.publishCapability };
  }

  seedEntry(collection: string, id: string, revision: string, fields: Record<string, string> = {}, live = false): FakeEntry {
    const entry = { id, collection, revision, live, url: `https://fixture.invalid/${id}`, fields };
    this.entries.set(`${collection}:${id}`, entry);
    return entry;
  }

  async resolve(target: DestinationTarget): Promise<DestinationResolve> {
    if (this.setupRequired) return { state: "setup_required", code: "destination_setup_required", detail: "No collection is mapped." };
    if (this.schemaUnsupported) return { state: "schema_unsupported", code: "destination_schema_unsupported", detail: "The collection has no supported fields." };
    if (target.collection === "missing-template") {
      return { state: "setup_required", code: "destination_setup_required", detail: "The collection has no template." };
    }
    if (target.entryId) {
      const entry = this.entries.get(`${target.collection ?? "entry"}:${target.entryId}`);
      if (!entry) return { state: "setup_required", code: "destination_entry_missing", detail: "The entry to update does not exist." };
      return { state: "ready", capabilities: this.capabilities(), entry: { id: entry.id, revision: entry.revision } };
    }
    return { state: "ready", capabilities: this.capabilities(), entry: null };
  }

  async write(input: DestinationWriteInput): Promise<DestinationWriteResult> {
    this.writeCalls += 1;
    this.writes.push(input);
    if (this.failNextWrite) {
      this.failNextWrite = false;
      throw new Error("network dropped after the request");
    }
    const existingForOperation = this.written.get(input.operationKey);
    if (existingForOperation) return existingForOperation;
    // One entry holds one value per slot. A locale with no slot of its own cannot be written
    // beside the primary, so the write is refused rather than delivering half the artifact.
    const unmapped = input.artifact.locales.slice(1).find((output) => this.unmappedLocales.includes(output.locale));
    if (unmapped) {
      const result: DestinationWriteResult = {
        state: "unsupported",
        code: "destination_locale_unmapped",
        detail: `${unmapped.locale} has no slot in this destination.`,
      };
      this.written.set(input.operationKey, result);
      return result;
    }
    const key = input.target.entryId ? `${input.target.collection ?? "entry"}:${input.target.entryId}` : null;
    const current = key ? this.entries.get(key) : null;
    if (current && input.expectedBaseRevision !== null && current.revision !== input.expectedBaseRevision) {
      const result: DestinationWriteResult = {
        state: "conflict",
        code: "destination_revision_conflict",
        detail: `Expected ${input.expectedBaseRevision}, found ${current.revision}.`,
      };
      this.written.set(input.operationKey, result);
      return result;
    }
    const fields = fieldsOf(input.artifact);
    let entry: FakeEntry;
    if (current) {
      this.counter += 1;
      entry = { ...current, revision: `rev-${this.counter}`, live: input.action === "publish" ? true : current.live, fields };
      this.entries.set(key!, entry);
    } else {
      this.counter += 1;
      const id = `entry-${this.counter}`;
      entry = {
        id,
        collection: input.target.collection ?? "entry",
        revision: `rev-${this.counter}`,
        live: input.action === "publish",
        url: `https://fixture.invalid/${id}`,
        fields,
      };
      this.entries.set(`${entry.collection}:${entry.id}`, entry);
    }
    const result: DestinationWriteResult = { state: "written", entryId: entry.id, revision: entry.revision, live: entry.live };
    this.written.set(input.operationKey, result);
    return result;
  }

  async read(input: { target: DestinationTarget; entryId: string }): Promise<DestinationReadResult> {
    this.readCalls += 1;
    if (this.readFailures > 0) {
      this.readFailures -= 1;
      return { state: "failed", code: "readback_failed", detail: "The destination did not answer." };
    }
    const entry = this.entries.get(`${input.target.collection ?? "entry"}:${input.entryId}`);
    if (!entry) return { state: "missing", code: "entry_missing" };
    return { state: "ok", entryId: entry.id, revision: entry.revision, live: entry.live, url: entry.url, fields: entry.fields };
  }
}

function fieldsOf(artifact: DestinationArtifact): Record<string, string> {
  const fields: Record<string, string> = { title: artifact.title, body: artifact.body };
  for (const output of artifact.locales) {
    fields[`title_${output.locale}`] = output.title;
    fields[`body_${output.locale}`] = output.body;
  }
  return fields;
}

/** A destination that cannot do anything yet: the honest needs-setup path. */
export class UnsupportedDestination implements DestinationAdapter {
  readonly name = "needs-setup";
  writeCalls = 0;

  capabilities(): DestinationCapabilities {
    return {
      draft: false,
      update: false,
      publish: false,
      readback: false,
      revalidate: false,
      rollback: false,
    };
  }

  async resolve(target: DestinationTarget): Promise<DestinationResolve> {
    void target;
    return { state: "setup_required", code: "destination_setup_required", detail: "This destination has not been set up." };
  }

  async write(): Promise<DestinationWriteResult> {
    this.writeCalls += 1;
    throw new Error("an unsupported destination must never be written");
  }

  async read(): Promise<DestinationReadResult> {
    return { state: "missing", code: "entry_missing" };
  }
}

export class FakeProvider implements EvidenceProviderClient {
  composeCalls = 0;
  request: Parameters<EvidenceProviderClient["compose"]>[0] | null = null;
  constructor(public result: ManifestResult = {
    state: "ok",
    manifest: {
      id: "manifest-1",
      hash: "sha256:manifest-1",
      itemCount: 3,
      gaps: [],
      expiresAt: null,
    },
  }) {}

  async compose(input: Parameters<EvidenceProviderClient["compose"]>[0]): Promise<ManifestResult> {
    this.composeCalls += 1;
    this.request = input;
    return this.result;
  }
}

export class FakeEditorial implements EditorialClient {
  submitCalls: { generationKey: string; manifest: EvidenceManifest }[] = [];
  observeCalls = 0;
  readonly generations = new Map<string, string>();
  private readonly stored = new Map<string, EditorialGeneration>();
  failAfterSubmitOnce = false;
  submitResult: EditorialGeneration | null = null;
  observeResult: EditorialGeneration | null = null;

  constructor(private readonly defaultAssessment: "verified" | "unassessed" | "held" = "verified") {}

  async submit(input: Parameters<EditorialClient["submit"]>[0]): Promise<EditorialGeneration> {
    this.submitCalls.push({ generationKey: input.generationKey, manifest: input.manifest });
    if (input.pinSubmission) {
      const pinned = await input.pinSubmission(
        input.mapping.editorialTenant,
        `fixture-digest:${input.generationKey}`,
      );
      if (!pinned) {
        return { state: "held", postId: null, code: "submission_changed", detail: "The pinned Editorial request changed." };
      }
    }
    const existing = this.stored.get(input.generationKey);
    if (existing) return existing;
    const postId = `post-${this.generations.size + 1}`;
    this.generations.set(input.generationKey, postId);
    const result: EditorialGeneration = this.submitResult ?? {
      state: "settled",
      postId,
      artifactHash: "sha256:artifact-1",
      assessment: this.defaultAssessment,
      outputs: [{ locale: input.locales[0] ?? "en", title: "Fixture article", body: "Fixture body, written from the manifest.", hash: "sha256:artifact-1" }],
      code: this.defaultAssessment === "held" ? "editorial_held" : undefined,
    };
    this.stored.set(input.generationKey, result);
    if (this.failAfterSubmitOnce) {
      this.failAfterSubmitOnce = false;
      throw new Error("the submit response was lost");
    }
    return result;
  }

  async observe(input: Parameters<EditorialClient["observe"]>[0]): Promise<EditorialGeneration> {
    this.observeCalls += 1;
    return this.observeResult ?? this.stored.get(input.generationKey) ?? { state: "running", postId: input.postId };
  }
}

const FIXTURE_MAPPING: ContentJobMapping = {
  tenantId: "fixture-customer",
  editorialTenant: "fixture-editorial",
  siteId: "fixture-crawl-site",
  projectId: "fixture-crawl-project",
  destinationSiteId: "fixture-site-ref",
  domain: null,
};

export function depsFor(parts: {
  destination: DestinationAdapter;
  provider?: FakeProvider;
  editorial?: FakeEditorial;
  mapping?: ContentJobMapping | MappingResult;
  afterStage?: ContentJobDeps["afterStage"];
  now?: ContentJobDeps["now"];
}): ContentJobDeps {
  const mapping = parts.mapping ?? FIXTURE_MAPPING;
  return {
    now: parts.now ?? (() => FIXED_NOW),
    destinationFor: async () => parts.destination,
    mappingFor: async () => ("state" in mapping ? mapping : { state: "ok", mapping }),
    provider: parts.provider ?? new FakeProvider(),
    editorial: parts.editorial ?? new FakeEditorial(),
    afterStage: parts.afterStage,
  };
}

/** Monday 7 December 2026, 09:00 UTC: a fixed instant, never the wall clock. */
export const FIXED_NOW = Date.parse("2026-12-07T09:00:00Z");

export function fixedClock(start = FIXED_NOW): { now: () => number; set: (value: number) => void; advance: (milliseconds: number) => void } {
  let now = start;
  return {
    now: () => now,
    set: (value: number) => {
      now = value;
    },
    advance: (milliseconds: number) => {
      now += milliseconds;
    },
  };
}
