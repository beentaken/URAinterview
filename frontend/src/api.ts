import type { Configuration } from "./configuration";

export interface SavedConfiguration {
  id: string;
  datasetId: string;
  name: string;
  config: Configuration;
  visibility: "private" | "published";
  isDefault: boolean;
  ownedByMe: boolean;
  createdAt: string;
  publishedAt: string | null;
}

const BASE = import.meta.env.VITE_API_URL ?? "";

/**
 * Anonymous identity: a random id kept in localStorage and sent as `X-User-Id`.
 * It lets the backend tell "my configurations" apart without a login system.
 * It is NOT authentication; swap for a real session/token when auth exists (only this file changes).
 */
function userId(): string {
  const KEY = "configurable-map:user-id";
  let id = localStorage.getItem(KEY);
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem(KEY, id);
  }
  return id;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

async function request<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(`${BASE}/api${path}`, {
    method: init.method ?? "GET",
    headers: { "Content-Type": "application/json", "X-User-Id": userId() },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const detail = data?.issues?.map((i: { path: string; message: string }) => `${i.path}: ${i.message}`).join("; ");
    throw new ApiError(res.status, detail || data?.message || data?.error || `Request failed (${res.status})`);
  }
  return data as T;
}

export const api = {
  list: () => request<{ items: SavedConfiguration[] }>("/configurations").then((r) => r.items),
  getDefault: () => request<SavedConfiguration>("/configurations/default"),
  create: (name: string, config: Configuration) =>
    request<SavedConfiguration>("/configurations", { method: "POST", body: { name, config } }),
  publish: (id: string) => request<SavedConfiguration>(`/configurations/${id}/publish`, { method: "POST" }),
  unpublish: (id: string) => request<SavedConfiguration>(`/configurations/${id}/unpublish`, { method: "POST" }),
};
