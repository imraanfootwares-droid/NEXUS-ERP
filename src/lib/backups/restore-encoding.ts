/**
 * Converts a value from an older (JSON) backup into what Postgres expects for that
 * column type. Current backups keep Postgres's own text and need no conversion.
 */
export function encodeRestoreValue(value: unknown, dataType: string | undefined): unknown {
  if (value === null || value === undefined) return null;
  if (dataType === "json" || dataType === "jsonb") return JSON.stringify(value);
  // Older backups wrote a date as a moment in UTC, which in India is the previous day.
  if (dataType === "date" && typeof value === "string" && value.includes("T")) {
    const d = new Date(value);
    const two = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
  }
  return value;
}
