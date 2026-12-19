import { z } from "zod";

/**
 * Validation schema for the `Configuration` payload.
 * Mirrors `frontend/src/configuration.ts` (the schema supplied with the starter app).
 *
 * EXTENSION: extract this into a shared workspace package (or generate both sides from
 * one OpenAPI/JSON-Schema source) so the two copies cannot drift apart.
 * EXTENSION: validate field names against the dataset's real field list (fetch the
 * FeatureServer metadata once and cache it) instead of only checking their shape.
 */
const fieldName = z.string().min(1).max(128);
const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, "must be a #rrggbb colour");

const ascendingBy = <T extends { value: number }>(stops: T[]) =>
  stops.every((s, i) => i === 0 || s.value > stops[i - 1].value);

const sizeStops = z
  .array(z.object({ value: z.number().finite(), size: z.number().positive().max(100) }))
  .min(2)
  .max(10)
  .refine(ascendingBy, "stop values must be strictly ascending");

const colorStops = z
  .array(z.object({ value: z.number().finite(), color: hexColor }))
  .min(2)
  .max(10)
  .refine(ascendingBy, "stop values must be strictly ascending");

export const configurationSchema = z.object({
  symbolConfig: z.object({
    size: z.object({ field: fieldName, stops: sizeStops }).optional(),
    color: z.object({ field: fieldName, stops: colorStops }).optional(),
  }),
  tableConfig: z.object({
    // Order = display order; a field that is absent is hidden.
    columns: z
      .array(fieldName)
      .min(1)
      .max(200)
      .refine((c) => new Set(c).size === c.length, "columns must be unique"),
  }),
});

export type Configuration = z.infer<typeof configurationSchema>;

export const createConfigurationSchema = z.object({
  name: z.string().trim().min(1).max(80),
  config: configurationSchema,
});

export type Visibility = "private" | "published";

/** What the API returns for a saved configuration. */
export interface SavedConfiguration {
  id: string;
  datasetId: string;
  name: string;
  config: Configuration;
  visibility: Visibility;
  isDefault: boolean;
  /** Opaque owner id; null for system configurations. Never the raw id of other users. */
  ownedByMe: boolean;
  createdAt: string;
  publishedAt: string | null;
}

export const USER_ID_PATTERN = /^[A-Za-z0-9-]{8,64}$/;
const userId = z.string().regex(USER_ID_PATTERN, "invalid user id");

/**
 * The four SCDF territorial divisions, used as built-in sharing groups.
 * Zone -> division per SCDF: 1st = south, 2nd = east, 3rd = north, 4th = west.
 */
export const ZONES = ["South", "East", "North", "West"] as const;
export type Zone = (typeof ZONES)[number];
export const DIVISION_OF_ZONE: Record<Zone, string> = {
  South: "1st SCDF Division",
  East: "2nd SCDF Division",
  North: "3rd SCDF Division",
  West: "4th SCDF Division",
};
export const zoneSchema = z.enum(ZONES);
export const setZoneSchema = z.object({ zone: zoneSchema }).strict();

/** Share with exactly one target: a person, a custom group, OR a whole division. */
export const shareTargetSchema = z.union([
  z.object({ userId }).strict(),
  z.object({ groupId: z.string().uuid() }).strict(),
  z.object({ zone: zoneSchema }).strict(),
]);

export const createGroupSchema = z.object({
  name: z.string().trim().min(1).max(80),
  memberIds: z.array(userId).min(1).max(100),
});

export interface Group {
  id: string;
  name: string;
  memberIds: string[];
}
export interface ShareList {
  users: string[];
  zones: Zone[];
  groups: Group[];
}
