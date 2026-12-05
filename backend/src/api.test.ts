import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { createApp } from "./app";
import { ConfigRepository } from "./db";
import { DEFAULT_CONFIGURATION } from "./defaults";

const ALICE = "alice-0001-aaaa";
const BOB = "bob-00002-bbbb";

let base = "";
let server: ReturnType<ReturnType<typeof createApp>["listen"]>;
const repo = new ConfigRepository(":memory:");

const call = (path: string, init: { method?: string; user?: string; body?: unknown } = {}) =>
  fetch(base + path, {
    method: init.method ?? "GET",
    headers: { "content-type": "application/json", ...(init.user ? { "x-user-id": init.user } : {}) },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });

const validBody = (name = "Mine") => ({
  name,
  config: {
    symbolConfig: { color: { field: "Height", stops: [{ value: 0, color: "#ffffff" }, { value: 50, color: "#ff0000" }] } },
    tableConfig: { columns: ["Tree_ID", "Height"] },
  },
});

before(() => {
  server = createApp(repo).listen(0);
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
});
after(() => {
  server.close();
  repo.close();
});

describe("configurations API", () => {
  it("serves the seeded default to anonymous users", async () => {
    const res = await call("/api/configurations/default");
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.isDefault, true);
    assert.deepEqual(body.config, DEFAULT_CONFIGURATION);
  });

  it("creates a private config, which only the owner can see", async () => {
    const res = await call("/api/configurations", { method: "POST", user: ALICE, body: validBody() });
    assert.equal(res.status, 201);
    const created = await res.json();
    assert.equal(created.visibility, "private");
    assert.equal(created.ownedByMe, true);

    assert.equal((await call(`/api/configurations/${created.id}`, { user: ALICE })).status, 200);
    assert.equal((await call(`/api/configurations/${created.id}`, { user: BOB })).status, 404);
    assert.equal((await call(`/api/configurations/${created.id}`)).status, 404);

    const bobList = (await (await call("/api/configurations", { user: BOB })).json()).items;
    assert.ok(!bobList.some((c: { id: string }) => c.id === created.id));
  });

  it("publishing shares it with other users; only the owner can publish", async () => {
    const created = await (await call("/api/configurations", { method: "POST", user: ALICE, body: validBody("Shared") })).json();

    // Bob cannot publish (or even discover) Alice's private config.
    assert.equal((await call(`/api/configurations/${created.id}/publish`, { method: "POST", user: BOB })).status, 404);

    const pub = await call(`/api/configurations/${created.id}/publish`, { method: "POST", user: ALICE });
    assert.equal(pub.status, 200);
    assert.equal((await pub.json()).visibility, "published");

    const seen = await (await call(`/api/configurations/${created.id}`, { user: BOB })).json();
    assert.equal(seen.name, "Shared");
    assert.equal(seen.ownedByMe, false);
    // Now that it is public, Bob gets 403 (not 404) when trying to publish/unpublish it.
    assert.equal((await call(`/api/configurations/${created.id}/unpublish`, { method: "POST", user: BOB })).status, 403);

    // Unpublish hides it again.
    await call(`/api/configurations/${created.id}/unpublish`, { method: "POST", user: ALICE });
    assert.equal((await call(`/api/configurations/${created.id}`, { user: BOB })).status, 404);
  });

  it("the default cannot be modified through the API", async () => {
    const res = await call("/api/configurations/default/unpublish", { method: "POST", user: ALICE });
    assert.equal(res.status, 403);
    assert.equal((await call("/api/configurations/default")).status, 200);
  });

  it("lists default first, then published and own configs", async () => {
    const items = (await (await call("/api/configurations", { user: ALICE })).json()).items;
    assert.equal(items[0].id, "default");
  });

  it("requires an identity to write", async () => {
    assert.equal((await call("/api/configurations", { method: "POST", body: validBody() })).status, 401);
    assert.equal((await call("/api/configurations", { method: "POST", user: "x", body: validBody() })).status, 401);
  });

  it("validates the payload", async () => {
    const bad = (mutate: (b: ReturnType<typeof validBody>) => void) => {
      const b = validBody();
      mutate(b);
      return call("/api/configurations", { method: "POST", user: ALICE, body: b });
    };
    assert.equal((await bad((b) => (b.name = "   "))).status, 400);
    assert.equal((await bad((b) => (b.config.tableConfig.columns = []))).status, 400);
    assert.equal((await bad((b) => (b.config.tableConfig.columns = ["a", "a"]))).status, 400);
    assert.equal((await bad((b) => (b.config.symbolConfig.color!.stops[0].color = "red"))).status, 400);
    assert.equal((await bad((b) => (b.config.symbolConfig.color!.stops[1].value = -5))).status, 400);
    const res = await call("/api/configurations", { method: "POST", user: ALICE, body: { nope: true } });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error, "validation_failed");
  });
});
