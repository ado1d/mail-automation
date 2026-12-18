/**
 * An error the API can answer with a specific HTTP status and a message the
 * operator can act on. The service layer throws these instead of letting plain
 * errors become generic 500s.
 */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "HttpError";
  }
}
