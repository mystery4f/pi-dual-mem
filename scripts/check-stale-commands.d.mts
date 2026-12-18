/** Types for `check-stale-commands.mjs`, which Node runs untyped and the unit test imports. */
export declare function scopedFiles(root: string): string[];
export declare function findViolations(
  files: string[],
  read?: (path: string) => string,
): string[];
