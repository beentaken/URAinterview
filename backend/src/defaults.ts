import type { Configuration } from "./schema";

export const DATASET_ID = "landscape-trees";
export const DEFAULT_CONFIG_ID = "default";

/**
 * The single predefined configuration. Seeded into the DB on startup (idempotent) so it
 * can be edited in one place and is served exactly like any other configuration.
 *
 * EXTENSION: more predefined configs = more entries in an array here (each with is_default
 * only on one of them), or move them to a migrations/seed folder managed by admins.
 */
export const DEFAULT_CONFIGURATION: Configuration = {
  symbolConfig: {
    color: {
      field: "Leaf_Area",
      stops: [
        { value: 10, color: "#ffffff" },
        { value: 40000, color: "#00fd00" },
      ],
    },
    size: {
      field: "Leaf_Bmass",
      stops: [
        { value: 0, size: 5 },
        { value: 700, size: 40 },
      ],
    },
  },
  tableConfig: {
    columns: ["Tree_ID", "Cmn_Name", "Sci_Name", "Status", "Condition", "Height", "Leaf_Area", "Leaf_Bmass"],
  },
};
