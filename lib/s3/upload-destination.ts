export const INVALID_S3_UPLOAD_KEY = "Choose an object key up to 1,024 UTF-8 bytes without line breaks or . and .. path segments.";

const encoder = new TextEncoder();

function safeKey(key: string) {
  return (
    key.length > 0 && key.length <= 1024 && key.isWellFormed() &&
    encoder.encode(key).byteLength <= 1024 &&
    !/[\r\n]/.test(key) &&
    !key.split("/").some((part) => part === "." || part === "..")
  );
}

export function isS3UploadObjectKey(key: unknown): key is string {
  return typeof key === "string" && safeKey(key) && !key.endsWith("/");
}

function withDelimiter(prefix: string) {
  return prefix && !prefix.endsWith("/") ? `${prefix}/` : prefix;
}

export function s3UploadKey(prefix: string, relativePath: string) {
  const key = `${withDelimiter(prefix)}${relativePath}`;
  if (!relativePath || relativePath.startsWith("/") || !isS3UploadObjectKey(key))
    throw new Error(INVALID_S3_UPLOAD_KEY);
  return key;
}

export function s3FolderMarkerKey(prefix: string, folderName: string) {
  const name = folderName.trim();
  const key = `${withDelimiter(prefix)}${withDelimiter(name)}`;
  if (!name || name.startsWith("/") || !safeKey(key))
    throw new Error(INVALID_S3_UPLOAD_KEY);
  return key;
}

export function s3UploadFilesFor(prefix: string, files: readonly File[]) {
  return files.map((file) => ({
    file,
    key: s3UploadKey(prefix, file.webkitRelativePath || file.name),
  }));
}
