import type { Configuration } from "./configuration";

/** Client-side mirror of the backend rules, so the UI can explain problems before a round trip
 *  and never hands ArcGIS a renderer it would reject. The backend remains the source of truth. */
export function validateConfig(c: Configuration): string | null {
  const stopsOk = (stops: { value: number }[]) =>
    stops.length >= 2 && stops.every((s, i) => Number.isFinite(s.value) && (i === 0 || s.value > stops[i - 1].value));
  const { color, size } = c.symbolConfig;
  if (color && !stopsOk(color.stops)) return "Colour stops need at least 2 values in ascending order.";
  if (size && !stopsOk(size.stops)) return "Size stops need at least 2 values in ascending order.";
  if (size && size.stops.some((s) => !(s.size > 0 && s.size <= 100))) return "Sizes must be between 1 and 100.";
  if (c.tableConfig.columns.length === 0) return "Show at least one column.";
  return null;
}
