/** Types for `check-acceptance-links.mjs`, which Node runs untyped and the unit test imports. */
export declare function scopedFiles(root: string): string[];
export declare function findMissing(files: string[], exists?: (path: string) => boolean): string[];
export declare function findDuplicateAdrNumbers(root: string): string[];
export declare function findHeadingMismatches(root: string): string[];
export declare function findGluedTableRows(root: string): string[];
