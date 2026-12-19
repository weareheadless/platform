/**
 * The Wix Data REST calls a CMS destination needs, and nothing else.
 *
 * Every call goes through `wixApiAt`, so the credential is the existing per-project
 * `client_credentials` flow in `connectors/wix-headless.ts`: a four-hour token, minted on demand,
 * cached by API base and client id, and never logged. The site header is deliberately not sent:
 * a connected site's credential belongs to exactly one Wix project, which is what scopes the
 * data call.
 *
 * The shapes here are the ones the published reference and the live API accept: `{ collection }`
 * for a collection, `{ dataItem }` for an insert, `{ patch: { fieldModifications } }` for a
 * partial update, `data._updatedDate` as the only per-item revision (serialised as `{"$date": "…"}`).
 */
import { WixError, fieldModifications, wixApiAt, type WixCredential } from "./connectors/wix-headless";

const API = "https://www.wixapis.com";

export type WixDraftItemsOptions = { draftsCollectionId?: string | null };

export type WixPlugin = {
  type?: string;
  draftItemsOptions?: WixDraftItemsOptions | null;
};

export type WixCollectionField = {
  /** The real slot name a delivered field must use. */
  key: string;
  displayName?: string;
  type: string;
  required?: boolean;
  readOnly?: boolean;
  immutable?: boolean;
  systemField?: boolean;
};

export type WixCollection = {
  id: string;
  revision: number | null;
  displayName: string | null;
  displayField: string | null;
  fields: {
    key: string;
    displayName: string;
    type: string;
    required: boolean;
    readOnly: boolean;
    immutable: boolean;
    systemField: boolean;
  }[];
  plugins: WixPlugin[];
};

export type WixDataItem = {
  id: string;
  dataCollectionId: string | null;
  data: Record<string, unknown>;
};

export type WixDataClient = {
  getCollection(id: string): Promise<WixCollection>;
  getItem(collection: string, id: string): Promise<WixDataItem>;
  insertItem(collection: string, data: Record<string, unknown>): Promise<WixDataItem>;
  updateItem(collection: string, id: string, data: Record<string, unknown>): Promise<WixDataItem>;
  createDraft(collection: string, id: string): Promise<void>;
  publishDraft(collection: string, id: string): Promise<void>;
  publishItem(collection: string, id: string): Promise<void>;
};

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function numberOf(value: unknown): number | null {
  const parsed = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  return Number.isFinite(parsed) ? parsed : null;
}

function fieldOf(value: unknown): WixCollection["fields"][number] | null {
  if (!value || typeof value !== "object") return null;
  const field = value as WixCollectionField;
  if (!text(field.key)) return null;
  return {
    key: text(field.key),
    displayName: text(field.displayName) || text(field.key),
    type: text(field.type).toUpperCase(),
    required: Boolean(field.required),
    readOnly: Boolean(field.readOnly),
    immutable: Boolean(field.immutable),
    systemField: Boolean(field.systemField),
  };
}

function collectionOf(payload: unknown, requestedId: string): WixCollection {
  const raw = payload && typeof payload === "object" ? (payload as { collection?: unknown }).collection ?? payload : null;
  if (!raw || typeof raw !== "object") throw new WixError(`Wix returned no collection ${requestedId}`, 502);
  const collection = raw as {
    id?: unknown;
    _id?: unknown;
    revision?: unknown;
    displayName?: unknown;
    displayField?: unknown;
    fields?: unknown;
    plugins?: unknown;
  };
  return {
    id: text(collection.id) || text(collection._id) || requestedId,
    revision: numberOf(collection.revision),
    displayName: text(collection.displayName) || null,
    displayField: text(collection.displayField) || null,
    fields: Array.isArray(collection.fields)
      ? collection.fields.flatMap((field) => {
          const normalised = fieldOf(field);
          return normalised ? [normalised] : [];
        })
      : [],
    plugins: Array.isArray(collection.plugins) ? (collection.plugins as WixPlugin[]) : [],
  };
}

function itemOf(payload: unknown): WixDataItem | null {
  const item = payload && typeof payload === "object" ? (payload as { dataItem?: unknown }).dataItem : null;
  if (!item || typeof item !== "object") return null;
  const record = item as { id?: unknown; dataCollectionId?: unknown; data?: unknown };
  if (!text(record.id)) return null;
  return {
    id: text(record.id),
    dataCollectionId: text(record.dataCollectionId) || null,
    data: record.data && typeof record.data === "object" && !Array.isArray(record.data) ? (record.data as Record<string, unknown>) : {},
  };
}

/** A client bound to one Wix project's credential. */
export function wixDataClient(credential: WixCredential, options: { baseUrl?: string } = {}): WixDataClient {
  const baseUrl = options.baseUrl ?? API;
  const call = (path: string, init: { method?: string; body?: unknown; search?: string } = {}): Promise<any> =>
    wixApiAt(baseUrl, credential, path, init);

  const read = async (collection: string, id: string): Promise<WixDataItem> => {
    const payload = await call(`/wix-data/v2/items/${encodeURIComponent(id)}`, {
      method: "GET",
      // A read straight after a write may hit a replica; the primary is the only honest answer.
      search: `dataCollectionId=${encodeURIComponent(collection)}&consistentRead=true`,
    });
    const item = itemOf(payload);
    if (!item) throw new WixError(`Wix returned no item ${id} in ${collection}`, 404);
    return item;
  };

  const insert = async (collection: string, data: Record<string, unknown>): Promise<WixDataItem> => {
    const payload = await call("/wix-data/v2/items", { body: { dataCollectionId: collection, dataItem: { data } } });
    const item = itemOf(payload);
    if (!item) throw new WixError(`Wix created no item in ${collection}`, 502);
    return item;
  };

  return {
    getCollection: async (id) => collectionOf(await call(`/wix-data/v2/collections/${encodeURIComponent(id)}`, { method: "GET" }), id),
    getItem: read,
    insertItem: insert,
    updateItem: async (collection, id, data) => {
      const modifications = fieldModifications(data);
      if (!modifications.length) throw new WixError("Nothing to update: no fields were sent", 400);
      const payload = await call(`/wix-data/v2/items/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: { dataCollectionId: collection, patch: { dataItemId: id, fieldModifications: modifications } },
      });
      const item = itemOf(payload);
      // An update that returns no body is still the update we asked for; the caller keeps what
      // it sent and a null revision, and the read-back decides the final state.
      return item ?? { id, dataCollectionId: collection, data };
    },
    createDraft: async (collection, id) => {
      await call("/wix-data/v2/items/create-draft", { body: { dataCollectionId: collection, dataItemId: id } });
    },
    publishDraft: async (collection, id) => {
      await call("/wix-data/v2/items/publish-draft", { body: { dataCollectionId: collection, dataItemId: id } });
    },
    publishItem: async (collection, id) => {
      await call("/wix-data/v2/items/publish", { body: { dataCollectionId: collection, dataItemId: id } });
    },
  };
}
