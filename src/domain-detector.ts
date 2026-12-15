/**
 * The public shape of a user-written `.domain.ts` file. The plugin loads the
 * file with Node's own type stripping; the editor gets this type through the
 * generated `tsconfig.json` in the detector directory.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

/** Operating-system names accepted by the config-based detector rules. */
export const DETECTOR_OS_VALUES = ["linux", "macos", "windows"] as const;
export type DetectorOs = (typeof DETECTOR_OS_VALUES)[number];

export interface DomainDetector {
  /** Shared-domain name, matching the same pattern as `domainDefinitions`. */
  readonly name: string;
  /** One sentence shown in the `Active domains` index and `/dual-mem status`. */
  readonly description: string;
  /** True activates the domain for the current session. */
  readonly detect: () => boolean;
}
