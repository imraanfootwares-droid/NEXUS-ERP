import { describe, expect, it } from "vitest";
import { migrationChecksums } from "../../scripts/migration-checksum";

describe("database change fingerprints", () => {
  const unix = "CREATE TABLE a (id int);\nALTER TABLE a ADD b text;\n";
  const windows = unix.replace(/\n/g, "\r\n");

  it("treats the same SQL with different line breaks as unchanged", () => {
    expect(migrationChecksums(windows).accepted).toContain(migrationChecksums(unix).checksum);
    expect(migrationChecksums(unix).accepted).toEqual(migrationChecksums(windows).accepted);
  });

  it("still notices a real change", () => {
    const edited = unix.replace("b text", "b int");
    expect(migrationChecksums(unix).accepted).not.toContain(migrationChecksums(edited).checksum);
  });
});
