import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { DATASET_ID, DEFAULT_CONFIG_ID, DEFAULT_CONFIGURATION } from "./defaults";
import type { Configuration, Group, SavedConfiguration, ShareList, Visibility, Zone } from "./schema";

interface Row {
  id: string;
  dataset_id: string;
  name: string;
  config_json: string;
  owner_id: string | null;
  visibility: Visibility;
  is_default: number;
  created_at: string;
  published_at: string | null;
}

/**
 * Repository over SQLite (Node's built-in `node:sqlite`, no native build step).
 * All SQL lives here, so swapping to Postgres only means re-implementing this class.
 *
 * Design note: the configuration body is stored as a JSON column. The backend never queries
 * *inside* it (it is validated on write and opaque on read), and the schema is expected to
 * evolve, so a JSON blob avoids a migration per new symbology option.
 */
export class ConfigRepository {
  private db: DatabaseSync;

  constructor(path = process.env.DB_PATH ?? "./data/app.db") {
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS configurations (
        id           TEXT PRIMARY KEY,
        dataset_id   TEXT NOT NULL,
        name         TEXT NOT NULL,
        config_json  TEXT NOT NULL,
        owner_id     TEXT,                              -- NULL = system-owned
        visibility   TEXT NOT NULL CHECK (visibility IN ('private','published')),
        is_default   INTEGER NOT NULL DEFAULT 0,
        created_at   TEXT NOT NULL,
        published_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_cfg_dataset_vis ON configurations(dataset_id, visibility);
      CREATE INDEX IF NOT EXISTS idx_cfg_owner ON configurations(owner_id);

      -- Sharing with individual people
      CREATE TABLE IF NOT EXISTS shares (
        config_id  TEXT NOT NULL REFERENCES configurations(id) ON DELETE CASCADE,
        user_id    TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (config_id, user_id)
      );
      CREATE INDEX IF NOT EXISTS idx_shares_user ON shares(user_id);

      -- Sharing with groups (a group is a named list of user ids owned by its creator)
      CREATE TABLE IF NOT EXISTS groups (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, owner_id TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS group_members (
        group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
        user_id  TEXT NOT NULL,
        PRIMARY KEY (group_id, user_id)
      );
      CREATE INDEX IF NOT EXISTS idx_members_user ON group_members(user_id);
      -- Division (zone) groups: each user declares which division they belong to
      CREATE TABLE IF NOT EXISTS user_zones (
        user_id TEXT PRIMARY KEY, zone TEXT NOT NULL CHECK (zone IN ('South','East','North','West'))
      );
      CREATE TABLE IF NOT EXISTS zone_shares (
        config_id TEXT NOT NULL REFERENCES configurations(id) ON DELETE CASCADE,
        zone      TEXT NOT NULL CHECK (zone IN ('South','East','North','West')),
        PRIMARY KEY (config_id, zone)
      );
      CREATE TABLE IF NOT EXISTS group_shares (
        config_id TEXT NOT NULL REFERENCES configurations(id) ON DELETE CASCADE,
        group_id  TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
        PRIMARY KEY (config_id, group_id)
      );
    `);
    this.seedDefault();
  }

  /** Idempotent: re-running updates the default to whatever is in defaults.ts. */
  private seedDefault() {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO configurations
           (id, dataset_id, name, config_json, owner_id, visibility, is_default, created_at, published_at)
         VALUES (?, ?, 'Default', ?, NULL, 'published', 1, ?, ?)
         ON CONFLICT(id) DO UPDATE SET config_json = excluded.config_json`,
      )
      .run(DEFAULT_CONFIG_ID, DATASET_ID, JSON.stringify(DEFAULT_CONFIGURATION), now, now);
  }

  private toModel(row: Row, viewerId: string | null): SavedConfiguration {
    return {
      id: row.id,
      datasetId: row.dataset_id,
      name: row.name,
      config: JSON.parse(row.config_json) as Configuration,
      visibility: row.visibility,
      isDefault: row.is_default === 1,
      ownedByMe: viewerId !== null && row.owner_id === viewerId,
      createdAt: row.created_at,
      publishedAt: row.published_at,
    };
  }

  /**
   * SQL predicate for "the viewer may see this row". Needs the viewer id bound 4 times, in order.
   * Visible if: published, owned by me, shared to me directly, shared to a group I'm in,
   * or shared to the division (zone) I belong to.
   */
  private static VISIBLE = `(
      visibility = 'published'
      OR owner_id = ?
      OR id IN (SELECT config_id FROM shares WHERE user_id = ?)
      OR id IN (SELECT gs.config_id FROM group_shares gs
                JOIN group_members gm ON gm.group_id = gs.group_id WHERE gm.user_id = ?)
      OR id IN (SELECT zs.config_id FROM zone_shares zs
                JOIN user_zones uz ON uz.zone = zs.zone WHERE uz.user_id = ?)
    )`;

  /** Default + published + the viewer's own + anything shared with them (directly or via a group). */
  listVisible(viewerId: string | null): SavedConfiguration[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM configurations
         WHERE dataset_id = ? AND ${ConfigRepository.VISIBLE}
         ORDER BY is_default DESC, created_at DESC`,
      )
      .all(DATASET_ID, viewerId, viewerId, viewerId, viewerId) as unknown as Row[];
    return rows.map((r) => this.toModel(r, viewerId));
  }

  /**
   * Returns the configuration if the viewer is allowed to see it, else undefined.
   * Callers deliberately can't tell "not found" from "private to someone else" (no id probing).
   */
  getVisible(id: string, viewerId: string | null): SavedConfiguration | undefined {
    const row = this.db
      .prepare(`SELECT * FROM configurations WHERE id = ? AND ${ConfigRepository.VISIBLE}`)
      .get(id, viewerId, viewerId, viewerId, viewerId) as unknown as Row | undefined;
    return row ? this.toModel(row, viewerId) : undefined;
  }

  create(ownerId: string, name: string, config: Configuration): SavedConfiguration {
    const id = randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO configurations
           (id, dataset_id, name, config_json, owner_id, visibility, is_default, created_at)
         VALUES (?, ?, ?, ?, ?, 'private', 0, ?)`,
      )
      .run(id, DATASET_ID, name, JSON.stringify(config), ownerId, now);
    return this.getVisible(id, ownerId)!;
  }

  /**
   * Shared ownership check for every owner-only action.
   * "not_found" hides other people's private configs; "forbidden" is for ones the caller can already see.
   */
  private checkOwner(id: string, ownerId: string): "ok" | "not_found" | "forbidden" {
    const row = this.db.prepare(`SELECT owner_id, visibility FROM configurations WHERE id = ?`).get(id) as unknown as
      | Pick<Row, "owner_id" | "visibility">
      | undefined;
    if (!row) return "not_found";
    if (row.owner_id === ownerId) return "ok";
    return row.visibility === "published" ? "forbidden" : "not_found";
  }

  /** Only the owner may change visibility; the default is never owned so it is immutable. */
  setVisibility(id: string, ownerId: string, visibility: Visibility): "ok" | "not_found" | "forbidden" {
    const check = this.checkOwner(id, ownerId);
    if (check !== "ok") return check;
    this.db
      .prepare(`UPDATE configurations SET visibility = ?, published_at = ? WHERE id = ?`)
      .run(visibility, visibility === "published" ? new Date().toISOString() : null, id);
    return "ok";
  }

  // ---------------------------------------------------------------- sharing: single users

  /** Share with ONE person. Idempotent. */
  shareWithUser(id: string, ownerId: string, userId: string): "ok" | "not_found" | "forbidden" {
    const check = this.checkOwner(id, ownerId);
    if (check !== "ok") return check;
    this.db
      .prepare(`INSERT OR IGNORE INTO shares (config_id, user_id, created_at) VALUES (?, ?, ?)`)
      .run(id, userId, new Date().toISOString());
    return "ok";
  }

  unshareWithUser(id: string, ownerId: string, userId: string): "ok" | "not_found" | "forbidden" {
    const check = this.checkOwner(id, ownerId);
    if (check !== "ok") return check;
    this.db.prepare(`DELETE FROM shares WHERE config_id = ? AND user_id = ?`).run(id, userId);
    return "ok";
  }

  // ---------------------------------------------------------------- sharing: divisions (zones)

  /** A user declares which SCDF division they belong to (self-declared; there is no login). */
  setUserZone(userId: string, zone: Zone) {
    this.db.prepare(`INSERT INTO user_zones (user_id, zone) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET zone = excluded.zone`).run(userId, zone);
  }

  getUserZone(userId: string): Zone | null {
    const row = this.db.prepare(`SELECT zone FROM user_zones WHERE user_id = ?`).get(userId) as unknown as { zone: Zone } | undefined;
    return row?.zone ?? null;
  }

  /** Share with EVERYONE in a division. Members who join later get access too. Idempotent. */
  shareWithZone(id: string, ownerId: string, zone: Zone): "ok" | "not_found" | "forbidden" {
    const check = this.checkOwner(id, ownerId);
    if (check !== "ok") return check;
    this.db.prepare(`INSERT OR IGNORE INTO zone_shares (config_id, zone) VALUES (?, ?)`).run(id, zone);
    return "ok";
  }

  unshareWithZone(id: string, ownerId: string, zone: Zone): "ok" | "not_found" | "forbidden" {
    const check = this.checkOwner(id, ownerId);
    if (check !== "ok") return check;
    this.db.prepare(`DELETE FROM zone_shares WHERE config_id = ? AND zone = ?`).run(id, zone);
    return "ok";
  }

  // ---------------------------------------------------------------- sharing: groups

  createGroup(ownerId: string, name: string, memberIds: string[]): Group {
    const id = randomUUID();
    const members = [...new Set(memberIds)];
    this.db.prepare(`INSERT INTO groups (id, name, owner_id, created_at) VALUES (?, ?, ?, ?)`).run(id, name, ownerId, new Date().toISOString());
    const add = this.db.prepare(`INSERT INTO group_members (group_id, user_id) VALUES (?, ?)`);
    for (const m of members) add.run(id, m);
    return { id, name, memberIds: members };
  }

  /** Groups the caller created. (Membership in someone else's group is not listed back to members.) */
  listGroups(ownerId: string): Group[] {
    const groups = this.db.prepare(`SELECT id, name FROM groups WHERE owner_id = ? ORDER BY created_at`).all(ownerId) as unknown as {
      id: string;
      name: string;
    }[];
    const members = this.db.prepare(`SELECT user_id FROM group_members WHERE group_id = ? ORDER BY user_id`);
    return groups.map((g) => ({
      ...g,
      memberIds: (members.all(g.id) as unknown as { user_id: string }[]).map((m) => m.user_id),
    }));
  }

  /** Share with a whole group. You can only share with groups you created. Idempotent. */
  shareWithGroup(id: string, ownerId: string, groupId: string): "ok" | "not_found" | "forbidden" {
    const check = this.checkOwner(id, ownerId);
    if (check !== "ok") return check;
    const group = this.db.prepare(`SELECT 1 FROM groups WHERE id = ? AND owner_id = ?`).get(groupId, ownerId);
    if (!group) return "not_found";
    this.db.prepare(`INSERT OR IGNORE INTO group_shares (config_id, group_id) VALUES (?, ?)`).run(id, groupId);
    return "ok";
  }

  unshareWithGroup(id: string, ownerId: string, groupId: string): "ok" | "not_found" | "forbidden" {
    const check = this.checkOwner(id, ownerId);
    if (check !== "ok") return check;
    this.db.prepare(`DELETE FROM group_shares WHERE config_id = ? AND group_id = ?`).run(id, groupId);
    return "ok";
  }

  /** Who a config is currently shared with (owner only). */
  listShares(id: string, ownerId: string): ShareList | "not_found" | "forbidden" {
    const check = this.checkOwner(id, ownerId);
    if (check !== "ok") return check;
    const users = (this.db.prepare(`SELECT user_id FROM shares WHERE config_id = ? ORDER BY user_id`).all(id) as unknown as { user_id: string }[]).map((r) => r.user_id);
    const groupIds = new Set((this.db.prepare(`SELECT group_id FROM group_shares WHERE config_id = ?`).all(id) as unknown as { group_id: string }[]).map((r) => r.group_id));
    const zones = (this.db.prepare(`SELECT zone FROM zone_shares WHERE config_id = ? ORDER BY zone`).all(id) as unknown as { zone: Zone }[]).map((r) => r.zone);
    return { users, zones, groups: this.listGroups(ownerId).filter((g) => groupIds.has(g.id)) };
  }

  close() {
    this.db.close();
  }
}
