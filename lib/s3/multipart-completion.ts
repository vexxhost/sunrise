export const S3_UPLOAD_COMPLETION_METADATA = "sunrise-upload-attempt";

export function isMultipartCompletionToken(token: unknown): token is string {
  return typeof token === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(token);
}

export class S3MultipartCompletionUnconfirmedError extends Error {
  constructor(options?: ErrorOptions) {
    super("Upload completion is unconfirmed. Check its status in Interrupted uploads.", options);
    this.name = "S3MultipartCompletionUnconfirmedError";
  }
}
