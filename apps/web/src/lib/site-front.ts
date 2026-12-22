/**
 * Receive one granted platform-site front artifact and install it on that site only.
 *
 * The container has no Cloudflare credential. It builds the granted commit, packs the front with
 * the same `front-artifact` rules (`manifest`, gzipped modules, asset bytes) and posts the packed
 * artifact here through the tenant service gateway. This module proves the caller's grant, the
 * site and repository, the artifact's provenance and fingerprint, stores it for that site
 * (`release-front --site` semantics) and installs it with the engine the site already runs
 * (`install-front` semantics). A dry-run grant runs every check and skips the Worker upload.
 */
import {
  MAX_MANIFEST_BYTES,
  StagedAssetError,
  frontFingerprint,
  frontManifestFingerprintAssets,
  gunzip,
  installFront,
  isFrontContract,
  referencedBlobIds,
  siteNames,
  stagedStorageFailure,
  storeFront,
  validateFrontArtifact,
  validateFrontReleaseManifest,
  verifyStagedPresence,
  writeReleaseRecord,
  writeState,
  type CloudflareAccount,
  type FrontManifest,
  type FrontReleaseManifest,
  type FrontSource,
  type ObjectStore,
  type PackagedFront,
} from "@platform/sites";

import type { Cloudflare } from "@platform/sites";
import { readPublishGrant, siteHosting, type PublishGrant } from "./publish-grants";
import { readSiteById, type SiteRow } from "./sites";
import type { D1Database } from "./d1";

const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;
const TREE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const FRONT_VERSION = /^[0-9a-f]{12}$/;
const API = "https://api.github.com";

export class SiteFrontError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly retryAfterSeconds?: number,
  ) {
    super(code);
    this.name = "SiteFrontError";
  }
}

const fail = (status: number, code: string, retryAfterSeconds?: number): never => {
  throw new SiteFrontError(status, code, retryAfterSeconds);
};

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);

function base64Bytes(value: unknown, code: string): Uint8Array {
  if (typeof value !== "string" || value.length === 0) return fail(400, code);
  try {
    const binary = atob(value);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
    return out;
  } catch {
    return fail(400, code);
  }
}

/** The wire shape the container posts to the internal route. */
export type SiteFrontUpload = {
  grantId: string;
  repository: string;
  commit: string;
  tree: string;
  manifest: FrontManifest;
  /** base64 of gzip(JSON.stringify(modules)), the same bytes a stored front carries. */
  modules: string;
  /** URL path -> base64 bytes. */
  assets: Record<string, string>;
};

/** Parse and prove the uploaded artifact before anything is written. */
export async function readSiteFrontUpload(raw: unknown, expected: FrontSource): Promise<PackagedFront> {
  if (!isRecord(raw)) return fail(400, "invalid_request");
  const manifest = raw.manifest;
  if (!isRecord(manifest)) return fail(400, "invalid_manifest");
  if (typeof manifest.version !== "string" || !FRONT_VERSION.test(manifest.version)) {
    return fail(400, "invalid_manifest");
  }
  if (!isFrontContract(manifest.contract as string)) return fail(400, "front_contract_unsupported");
  if (!isRecord(manifest.assets)) return fail(400, "invalid_manifest");
  if (manifest.designs !== undefined && !isRecord(manifest.designs)) return fail(400, "invalid_manifest");

  let staged: FrontReleaseManifest | undefined;
  if (manifest.staged !== undefined) {
    try {
      const text = JSON.stringify(manifest.staged);
      if (new TextEncoder().encode(text).byteLength > MAX_MANIFEST_BYTES) return fail(400, "manifest_too_large");
      staged = validateFrontReleaseManifest(manifest.staged);
    } catch (error) {
      if (error instanceof StagedAssetError && error.code === "manifest_too_large") return fail(400, "manifest_too_large");
      return fail(400, "invalid_staged_manifest");
    }
    const inlinePaths = new Set(Object.keys(manifest.assets));
    for (const entry of staged.entries) {
      if (inlinePaths.has(entry.path)) return fail(400, "staged_path_conflict");
    }
    manifest.staged = staged;
  }

  const modulesBytes = base64Bytes(raw.modules, "invalid_modules");
  let modules: unknown;
  try {
    modules = JSON.parse(await gunzip(modulesBytes));
  } catch {
    return fail(400, "invalid_modules");
  }
  if (!isRecord(modules) || !Object.values(modules).every((source) => typeof source === "string")) {
    return fail(400, "invalid_modules");
  }
  const typedModules = modules as Record<string, string>;
  const manifestAssets = manifest.assets;
  const uploadedAssets = raw.assets;
  if (!isRecord(uploadedAssets)) return fail(400, "invalid_assets");
  const manifestPaths = Object.keys(manifestAssets);
  const uploadPaths = Object.keys(uploadedAssets);
  if (manifestPaths.length !== uploadPaths.length || manifestPaths.some((path) => !(path in uploadedAssets))) {
    return fail(400, "asset_set_mismatch");
  }

  const assets: PackagedFront["assets"] = {};
  for (const path of manifestPaths) {
    const entry = manifestAssets[path];
    if (
      !isRecord(entry) ||
      typeof entry.hash !== "string" ||
      !/^[0-9a-f]{32}$/.test(entry.hash) ||
      typeof entry.size !== "number" ||
      !Number.isFinite(entry.size) ||
      entry.size < 0 ||
      typeof entry.contentType !== "string" ||
      !entry.contentType
    ) {
      return fail(400, "invalid_manifest");
    }
    const bytes = base64Bytes(uploadedAssets[path], "invalid_assets");
    if (bytes.length !== entry.size) return fail(400, "asset_size_mismatch");
    assets[path] = { hash: entry.hash, size: entry.size, contentType: entry.contentType, bytes };
  }

  const typedManifest = manifest as unknown as FrontManifest;
  try {
    await validateFrontArtifact({ manifest: typedManifest, modules: typedModules }, expected);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (error instanceof StagedAssetError) return fail(400, "invalid_staged_manifest");
    if (/lists .* in both/.test(message)) return fail(400, "staged_path_conflict");
    if (/provenance|built from/.test(message)) return fail(400, "provenance_mismatch");
    if (/does not match its bytes/.test(message)) return fail(400, "fingerprint_mismatch");
    return fail(400, "invalid_artifact");
  }
  const fingerprintAssets = staged ? frontManifestFingerprintAssets(typedManifest) : (manifestAssets as FrontManifest["assets"]);
  const version = await frontFingerprint(typedModules, fingerprintAssets);
  if (version !== typedManifest.version) return fail(400, "fingerprint_mismatch");
  return {
    version,
    modules: typedModules,
    assets,
    designs: (typedManifest.designs ?? {}) as FrontManifest["designs"],
    manifest: typedManifest,
  };
}

/** The R2 binding as a read/write `FrontObjectStore` (the store's own upload writes objects). */
export function releasesStore(bucket: {
  get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>;
  put(
    key: string,
    value: ArrayBuffer | ArrayBufferView | string | ReadableStream,
    options?: { httpMetadata?: { contentType?: string } },
  ): Promise<unknown>;
}): ObjectStore & { put(key: string, body: Uint8Array | string, contentType: string): Promise<void> } {
  return {
    async get(key) {
      const object = await bucket.get(key);
      return object ? new Uint8Array(await object.arrayBuffer()) : null;
    },
    async put(key, body, contentType) {
      await bucket.put(key, body as unknown as ArrayBuffer | ArrayBufferView | string, { httpMetadata: { contentType } });
    },
  };
}

export async function githubCommitTree(
  token: string,
  repository: string,
  commit: string,
  fetcher: typeof fetch = fetch,
): Promise<string> {
  if (!REPO.test(repository)) return fail(400, "invalid_repository");
  if (!COMMIT.test(commit)) return fail(400, "invalid_commit");
  let response: Response;
  try {
    response = await fetcher(`${API}/repos/${repository}/git/commits/${commit}`, {
      method: "GET",
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/vnd.github+json",
        "user-agent": "WeAreHeadless/1.0",
        "x-github-api-version": "2022-11-28",
      },
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    return fail(502, "github_unreachable");
  }
  if (!response.ok) return fail(response.status === 404 ? 400 : 502, response.status === 404 ? "commit_not_found" : "github_unreadable");
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return fail(502, "github_unreadable");
  }
  const tree = isRecord(body) && isRecord(body.tree) && typeof body.tree.sha === "string" ? body.tree.sha.toLowerCase() : "";
  if (!TREE.test(tree)) return fail(502, "github_unreadable");
  return tree;
}

export async function verifyCommitTree(
  repository: string,
  commit: string,
  tree: string,
  token: string,
  fetcher: typeof fetch = fetch,
): Promise<void> {
  if (!TREE.test(tree)) return fail(400, "invalid_tree");
  const actual = await githubCommitTree(token, repository, commit, fetcher);
  if (actual !== tree.toLowerCase()) fail(400, "tree_mismatch");
}

export type SiteFrontDependencies = {
  database: D1Database;
  releases: Parameters<typeof releasesStore>[0];
  cf: Cloudflare;
  githubToken: string;
  tenant: string;
  /** The account token for the site bucket's R2 REST metadata/release writes. */
  account: CloudflareAccount;
  fetcher?: typeof fetch;
  /**
   * Real progress transitions for the grant's release row. The route performing the store and
   * install reports upload and swap where they actually happen; a missing callback leaves the
   * container's own reports in charge and never changes the accepted artifact.
   */
  onProgress?: (event: {
    grantId: string;
    step: "upload" | "swap";
    status: "running" | "succeeded" | "failed";
    detail?: string | null;
  }) => Promise<void> | void;
};

async function reportProgress(
  deps: SiteFrontDependencies,
  event: {
    grantId: string;
    step: "upload" | "swap";
    status: "running" | "succeeded" | "failed";
    detail?: string | null;
  },
): Promise<void> {
  try {
    await deps.onProgress?.(event);
  } catch {
    // Progress is informational; the granted artifact and its result are the authority.
  }
}

export type SiteFrontResult = {
  ok: true;
  grantId: string;
  siteId: string;
  version: string;
  stored: boolean;
  installed: boolean;
  dryRun: boolean;
  url: string | null;
};

async function openGrant(database: D1Database, tenant: string, grantId: string): Promise<PublishGrant> {
  const grant = await readPublishGrant(database, grantId);
  if (!grant || grant.tenant !== tenant) return fail(404, "unknown_grant");
  if (grant.status === "succeeded" || grant.status === "failed" || grant.status === "expired") return fail(409, "grant_closed");
  if (Date.parse(grant.expiresAt) <= Date.now()) return fail(409, "grant_expired");
  return grant;
}

function publicUrl(site: SiteRow): string {
  if (site.domain && site.domain_status === "active") return `https://${site.domain}`;
  return (site.url || siteNames(site.id).url).replace(/\/+$/, "");
}

/**
 * Validate the grant + artifact, store it for one site and install it (or preflight a dry run).
 */
export async function acceptSiteFront(deps: SiteFrontDependencies, raw: unknown): Promise<SiteFrontResult> {
  if (!isRecord(raw)) return fail(400, "invalid_request");
  const grantId = typeof raw.grantId === "string" ? raw.grantId.trim() : "";
  if (!grantId || grantId.length > 128) return fail(400, "invalid_grant_id");
  const grant = await openGrant(deps.database, deps.tenant, grantId);

  const repository = typeof raw.repository === "string" ? raw.repository.trim() : "";
  const commit = typeof raw.commit === "string" ? raw.commit.trim() : "";
  const tree = typeof raw.tree === "string" ? raw.tree.trim() : "";
  if (!REPO.test(repository)) return fail(400, "invalid_repository");
  if (!COMMIT.test(commit)) return fail(400, "invalid_commit");
  if (commit.toLowerCase() !== grant.commit.toLowerCase()) return fail(400, "commit_mismatch");
  if (!TREE.test(tree)) return fail(400, "invalid_tree");

  const site = await readSiteById(deps.database, grant.siteId);
  if (!site || site.customer_id !== deps.tenant) return fail(404, "unknown_site");
  if (siteHosting(site) !== "platform") return fail(409, "not_a_platform_site");
  if ((site.code_repo ?? "").trim() !== repository) return fail(409, "repository_mismatch");

  await verifyCommitTree(repository, commit, tree, deps.githubToken, deps.fetcher ?? fetch);

  const source: FrontSource = { repo: repository, sha: commit, tree };
  const packaged = await readSiteFrontUpload(raw, source);
  const staged = packaged.manifest.staged;
  const bucket = siteNames(site.id).bucket;
  const fetcher = deps.fetcher ?? fetch;
  if (staged) {
    // Every referenced blob must be listed at its declared size *and* have its metadata entry; a
    // refusal installs nothing. A store failure is not an absence — it answers "come back later"
    // so a rate-limited listing can never be read as a front whose blobs went away.
    let presence: Awaited<ReturnType<typeof verifyStagedPresence>>;
    try {
      presence = await verifyStagedPresence(deps.account, bucket, staged, fetcher);
    } catch (error) {
      const mapped = stagedStorageFailure(error);
      if (!mapped) throw error;
      return fail(mapped.status, mapped.code, mapped.retryAfterSeconds);
    }
    if (!presence.ok) {
      return fail(409, presence.reason === "missing" ? "staged_asset_missing" : "staged_asset_size_mismatch");
    }
  }
  const store = releasesStore(deps.releases);
  const stored = await storeFront(store, packaged, {
    site: site.id,
    provenance: source,
  });
  if (!grant.dryRun) {
    // The reference list sits next to the release record the engine reads for FRONT_VERSION.
    const manifest: FrontReleaseManifest = staged ?? { version: 1, entries: [] };
    await writeReleaseRecord(
      deps.account,
      bucket,
      {
        version: packaged.version,
        installedAt: new Date().toISOString(),
        references: referencedBlobIds(manifest),
        manifest,
        front: packaged.version,
      },
      fetcher,
    );
  }
  await reportProgress(deps, { grantId: grant.id, step: "upload", status: "succeeded" });
  if (!grant.dryRun) {
    await reportProgress(deps, { grantId: grant.id, step: "swap", status: "running" });
  }
  const installed = await installFront({
    store,
    cf: deps.cf,
    site: site.id,
    front: packaged.version,
    dryRun: grant.dryRun,
    log: () => undefined,
  });
  if (!grant.dryRun) {
    await writeState(deps.account, bucket, packaged.version, fetcher);
    await reportProgress(deps, { grantId: grant.id, step: "swap", status: "succeeded" });
  }
  return {
    ok: true,
    grantId: grant.id,
    siteId: site.id,
    version: installed.front,
    stored: stored.stored,
    installed: !grant.dryRun,
    dryRun: grant.dryRun,
    url: grant.dryRun ? null : publicUrl(site),
  };
}
