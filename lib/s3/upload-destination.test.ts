import { describe, expect, it } from "vitest";
import { isS3UploadObjectKey, s3FolderMarkerKey, s3UploadFilesFor, s3UploadKey } from "./upload-destination";

describe("S3 upload destinations", () => {
  it("keeps exact prefixes and literal percent escapes", () => {
    expect(s3UploadKey("/images//", "nested/100% # caf\u00e9.txt"))
      .toBe("/images//nested/100% # caf\u00e9.txt");
    expect(s3UploadKey("/", "%2e/notes.txt")).toBe("/%2e/notes.txt");
    expect(s3UploadKey("images/2026", "linux/sunrise.img")).toBe("images/2026/linux/sunrise.img");
    expect(s3UploadKey("", "sunrise.img")).toBe("sunrise.img");
  });

  it("uses the same key builder for file and folder-picker batches", () => {
    const first = new File(["a"], "caf\u00e9.txt");
    const directoryFile = Object.assign(new File(["b"], "child.txt"), { webkitRelativePath: "chosen/child.txt" });
    expect(s3UploadFilesFor("/images//", [first, directoryFile])).toEqual([
      { file: first, key: "/images//caf\u00e9.txt" },
      { file: directoryFile, key: "/images//chosen/child.txt" },
    ]);
  });

  it("creates a marker in the literal parent and preserves the supplied subfolder path", () => {
    expect(s3FolderMarkerKey("/images//", "Q1//charts/")).toBe("/images//Q1//charts/");
    expect(s3FolderMarkerKey("/", "new")).toBe("/new/");
    expect(() => s3FolderMarkerKey("/images//", "../wrong")).toThrow();
    expect(() => s3FolderMarkerKey("/images//", "/wrong")).toThrow();
  });

  it.each(["", "folder/", "folder/./file", "folder/../file", "foo\nbar", "bad\ud800", "\u00e9".repeat(513)])(
    "rejects an invalid file key without rewriting it (%j)", (key) => {
      expect(isS3UploadObjectKey(key)).toBe(false);
    },
  );

  it("checks the UTF-8 limit, not the number of characters", () => {
    expect(isS3UploadObjectKey("\u00e9".repeat(512))).toBe(true);
    expect(() => s3UploadKey("/images//", "/not-relative.txt")).toThrow();
  });
});
