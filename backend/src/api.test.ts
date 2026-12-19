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

describe("sharing with a single person or a group", () => {
  const CAROL = "carol-0003-cccc";
  const mk = async (name: string) =>
    (await (await call("/api/configurations", { method: "POST", user: ALICE, body: validBody(name) })).json()) as { id: string };
  const canSee = async (id: string, user: string) => (await call(`/api/configurations/${id}`, { user })).status === 200;

  it("sharing with one person lets only that person see it", async () => {
    const { id } = await mk("For Bob only");
    const res = await call(`/api/configurations/${id}/shares`, { method: "POST", user: ALICE, body: { userId: BOB } });
    assert.equal(res.status, 201);
    assert.deepEqual((await res.json()).users, [BOB]);

    assert.equal(await canSee(id, BOB), true);
    assert.equal(await canSee(id, CAROL), false);
    // It also shows up in Bob's list, flagged as not his.
    const list = (await (await call("/api/configurations", { user: BOB })).json()).items;
    assert.equal(list.find((c: { id: string }) => c.id === id)?.ownedByMe, false);
  });

  it("unsharing a person removes their access", async () => {
    const { id } = await mk("Temp");
    await call(`/api/configurations/${id}/shares`, { method: "POST", user: ALICE, body: { userId: BOB } });
    const res = await call(`/api/configurations/${id}/shares/users/${BOB}`, { method: "DELETE", user: ALICE });
    assert.equal(res.status, 200);
    assert.equal(await canSee(id, BOB), false);
  });

  it("sharing with a group gives every member access", async () => {
    const group = await (await call("/api/groups", { method: "POST", user: ALICE, body: { name: "Team", memberIds: [BOB, CAROL] } })).json();
    assert.equal(group.memberIds.length, 2);
    const { id } = await mk("For the team");
    assert.equal((await call(`/api/configurations/${id}/shares`, { method: "POST", user: ALICE, body: { groupId: group.id } })).status, 201);
    assert.equal(await canSee(id, BOB), true);
    assert.equal(await canSee(id, CAROL), true);
    assert.equal(await canSee(id, "dave-0004-dddd"), false);

    // Removing the group share revokes everyone at once.
    await call(`/api/configurations/${id}/shares/groups/${group.id}`, { method: "DELETE", user: ALICE });
    assert.equal(await canSee(id, BOB), false);
  });

  it("only the owner can manage sharing and can't use someone else's group", async () => {
    const { id } = await mk("Locked");
    assert.equal((await call(`/api/configurations/${id}/shares`, { method: "POST", user: BOB, body: { userId: CAROL } })).status, 404);
    assert.equal((await call(`/api/configurations/${id}/shares`, { user: BOB })).status, 404);

    const bobsGroup = await (await call("/api/groups", { method: "POST", user: BOB, body: { name: "Bobs", memberIds: [CAROL] } })).json();
    assert.equal((await call(`/api/configurations/${id}/shares`, { method: "POST", user: ALICE, body: { groupId: bobsGroup.id } })).status, 404);
    // The default can't be shared out either.
    assert.equal((await call("/api/configurations/default/shares", { method: "POST", user: ALICE, body: { userId: BOB } })).status, 403);
  });

  it("lists who a config is shared with and validates the target", async () => {
    const { id } = await mk("Audit");
    const group = await (await call("/api/groups", { method: "POST", user: ALICE, body: { name: "G", memberIds: [BOB] } })).json();
    await call(`/api/configurations/${id}/shares`, { method: "POST", user: ALICE, body: { userId: CAROL } });
    await call(`/api/configurations/${id}/shares`, { method: "POST", user: ALICE, body: { groupId: group.id } });
    const shares = await (await call(`/api/configurations/${id}/shares`, { user: ALICE })).json();
    assert.deepEqual(shares.users, [CAROL]);
    assert.equal(shares.groups[0].id, group.id);

    const bad = (body: unknown) => call(`/api/configurations/${id}/shares`, { method: "POST", user: ALICE, body });
    assert.equal((await bad({})).status, 400);
    assert.equal((await bad({ userId: "x" })).status, 400);
    assert.equal((await bad({ userId: BOB, groupId: group.id })).status, 400); // exactly one target
    assert.equal((await call("/api/groups", { method: "POST", user: ALICE, body: { name: "Empty", memberIds: [] } })).status, 400);
  });
});


describe("sharing with a division (zone)", () => {
  const NORTH_USER = "north-user-0001";
  const WEST_USER = "west-user-00001";
  const mk = async () =>
    (await (await call("/api/configurations", { method: "POST", user: ALICE, body: validBody("Zone cfg") })).json()) as { id: string };
  const canSee = async (id: string, user: string) => (await call(`/api/configurations/${id}`, { user })).status === 200;

  it("lists the four zones with their SCDF division", async () => {
    const items = (await (await call("/api/zones")).json()).items;
    assert.deepEqual(items.map((i: { zone: string }) => i.zone), ["South", "East", "North", "West"]);
    assert.equal(items.find((i: { zone: string }) => i.zone === "North").division, "3rd SCDF Division");
  });

  it("lets a user join a division, and rejects unknown ones", async () => {
    assert.equal((await call("/api/me/zone", { method: "PUT", user: NORTH_USER, body: { zone: "North" } })).status, 200);
    assert.equal((await (await call("/api/me/zone", { user: NORTH_USER })).json()).zone, "North");
    assert.equal((await call("/api/me/zone", { method: "PUT", user: NORTH_USER, body: { zone: "Central" } })).status, 400);
  });

  it("sharing with North reaches everyone in North, and nobody else", async () => {
    await call("/api/me/zone", { method: "PUT", user: NORTH_USER, body: { zone: "North" } });
    await call("/api/me/zone", { method: "PUT", user: WEST_USER, body: { zone: "West" } });
    const { id } = await mk();
    const res = await call(`/api/configurations/${id}/shares`, { method: "POST", user: ALICE, body: { zone: "North" } });
    assert.equal(res.status, 201);
    assert.deepEqual((await res.json()).zones, ["North"]);
    assert.equal(await canSee(id, NORTH_USER), true);
    assert.equal(await canSee(id, WEST_USER), false);

    // A person who joins North later gets access automatically.
    const LATE = "late-joiner-0001";
    assert.equal(await canSee(id, LATE), false);
    await call("/api/me/zone", { method: "PUT", user: LATE, body: { zone: "North" } });
    assert.equal(await canSee(id, LATE), true);

    // Moving to another division takes the access away; revoking the share removes it for all.
    await call("/api/me/zone", { method: "PUT", user: LATE, body: { zone: "East" } });
    assert.equal(await canSee(id, LATE), false);
    await call(`/api/configurations/${id}/shares/zones/North`, { method: "DELETE", user: ALICE });
    assert.equal(await canSee(id, NORTH_USER), false);
  });

  it("only the owner can share with a division", async () => {
    const { id } = await mk();
    assert.equal((await call(`/api/configurations/${id}/shares`, { method: "POST", user: BOB, body: { zone: "West" } })).status, 404);
    assert.equal((await call(`/api/configurations/${id}/shares`, { method: "POST", user: ALICE, body: { zone: "Nowhere" } })).status, 400);
  });
});
