/**
 * Error normalization helpers shared across modules.
 *
 * ADR-0099 records why these live in one module: the same `instanceof Error`
 * unwrapping was copied into every caller, and a small shared helper keeps
 * error text and error codes consistent.
 */

/** Return an error's message, or the stringified value for non-Error throws. */
export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Alias of {@link errorText} for callers that historically used this name. */
export const errorMessage = errorText;

/** Return a non-Error object's string `code` field, or `undefined` when absent. */
export function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { code?: unknown }).code)
    : undefined;
}
