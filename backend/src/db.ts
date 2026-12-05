import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { DATASET_ID, DEFAULT_CONFIG_ID, DEFAULT_CONFIGURATION } from "./defaults";
import type { Configuration, SavedConfiguration, Visibility } from "./schema";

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

  /** Default + everything published + the viewer's own (private or published). */
  listVisible(viewerId: string | null): SavedConfiguration[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM configurations
         WHERE dataset_id = ? AND (visibility = 'published' OR owner_id = ?)
         ORDER BY is_default DESC, created_at DESC`,
      )
      .all(DATASET_ID, viewerId) as unknown as Row[];
    return rows.map((r) => this.toModel(r, viewerId));
  }

  /**
   * Returns the configuration if the viewer is allowed to see it, else undefined.
   * Callers deliberately can't tell "not found" from "private to someone else" (no id probing).
   */
  getVisible(id: string, viewerId: string | null): SavedConfiguration | undefined {
    const row = this.db.prepare(`SELECT * FROM configurations WHERE id = ?`).get(id) as unknown as Row | undefined;
    if (!row) return undefined;
    if (row.visibility !== "published" && row.owner_id !== viewerId) return undefined;
    return this.toModel(row, viewerId);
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

  /** Only the owner may change visibility; the default is never owned so it is immutable. */
  setVisibility(id: string, ownerId: string, visibility: Visibility): "ok" | "not_found" | "forbidden" {
    const row = this.db.prepare(`SELECT owner_id, visibility FROM configurations WHERE id = ?`).get(id) as unknown as
      | Pick<Row, "owner_id" | "visibility">
      | undefined;
    if (!row) return "not_found";
    if (row.owner_id !== ownerId) {
      // Don't leak the existence of someone else's private config.
      return row.visibility === "published" ? "forbidden" : "not_found";
    }
    this.db
      .prepare(`UPDATE configurations SET visibility = ?, published_at = ? WHERE id = ?`)
      .run(visibility, visibility === "published" ? new Date().toISOString() : null, id);
    return "ok";
  }

  close() {
    this.db.close();
  }
}
