/**
 * Runtime defaults derived from `pi-dual-mem.schema.json`; no duplicated
 * constant tables. Validators and business enums are re-exported alongside.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { configDefaultValue } from "./config-schema.js";

export const DEFAULT_INDEX_CHAR_LIMIT = configDefaultValue<number>("limits.index");
export const DEFAULT_INJECTION_CHAR_LIMIT = configDefaultValue<number>("limits.injection");
export const DEFAULT_ENTRY_BODY_CHAR_LIMIT = configDefaultValue<number>("limits.entryBody");
export const DEFAULT_DESCRIPTION_CHAR_LIMIT = configDefaultValue<number>("limits.description");
export const DEFAULT_CURATE_HEURISTICS = configDefaultValue<boolean>("curate.heuristics");
export const DEFAULT_CURATE_MAX_PENDING = configDefaultValue<number>("curate.maxPending");
export const DEFAULT_PENDING_EXPIRE_DAYS = configDefaultValue<number>("pending.expireDays");
export const DEFAULT_CAPTURE_ASSISTANT = configDefaultValue<boolean>("capture.assistant");
export const DEFAULT_CAPTURE_THINKING = configDefaultValue<boolean>("capture.thinking");
export const DEFAULT_CAPTURE_WINDOW = configDefaultValue<number>("capture.window");
export const DEFAULT_CAPTURE_TOOL_CALLS_ENABLED = configDefaultValue<boolean>(
  "capture.toolCalls.enabled",
);
export const DEFAULT_CAPTURE_TOOL_CALLS_PATHS =
  configDefaultValue<boolean>("capture.toolCalls.paths");
export const DEFAULT_CAPTURE_TOOL_CALLS_FAILURES = configDefaultValue<boolean>(
  "capture.toolCalls.failures",
);
export const DEFAULT_CANDIDATE_SUMMARY_WINDOW = configDefaultValue<number>(
  "dream.candidateSummaryWindow",
);
export const DEFAULT_DREAM_DAILY_CALL_LIMIT = configDefaultValue<number>("dream.dailyCallLimit");
export const DEFAULT_DEBUG_ENABLED = configDefaultValue<boolean>("debug.enabled");
export const DEFAULT_RECALL_AUTO_ENABLED = configDefaultValue<boolean>("recall.auto.enabled");
export const DEFAULT_RECALL_MAX_CONFIRMED = configDefaultValue<number>("recall.auto.maxConfirmed");
export const DEFAULT_RECALL_MAX_PENDING = configDefaultValue<number>("recall.auto.maxPending");
export const DEFAULT_RECALL_MAX_CHARS = configDefaultValue<number>("recall.auto.maxChars");
export const DEFAULT_DREAM_NIGHTLY_AT = configDefaultValue<string>("dream.nightly.at");

export {
  type ConfigFieldValidator,
  DREAM_THINKING_LEVELS,
  isValidNightlyAt,
  NIGHTLY_AT_PATTERN,
  NIGHTLY_AT_PATTERN_SOURCE,
  PANEL_INTEGER_ERROR,
  parsePositiveInteger,
  RECALL_ITEM_LIMIT_RANGE,
  RECALL_MAX_CHARS_RANGE,
  validateDomainName,
  validateHostname,
  validateNonEmpty,
  validatePositiveInteger,
  validateTime,
  WRITE_POLICIES,
} from "./config-validators.js";
