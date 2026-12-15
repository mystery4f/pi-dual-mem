/**
 * Shared content-safety rules for memory entries. The write path rejects
 * prompt-shaping tags and invisible format characters; the injection boundary
 * neutralizes them idempotently so hand-edited or legacy files cannot break
 * system-prompt section boundaries.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

/** Remove invisible Unicode format characters (bidi controls, zero-width chars, etc.). */
function stripFormatChars(text: string): string {
  return text.replace(/\p{Cf}/gu, "");
}

/** Escape tag-like fragments without touching ordinary angle brackets such as `<T>`. */
function escapeTags(text: string): string {
  return text.replace(
    /<\s*\/?\s*[A-Za-z][A-Za-z0-9_-]+(?:\s[^<>\n]*)?\s*>/g,
    (match) => `&lt;${match.slice(1, -1)}&gt;`,
  );
}

/**
 * Neutralize injected text for prompt display. Format characters are stripped
 * before tag detection so obfuscated tags become visible and are escaped too.
 * Applying this twice returns the same text.
 */
export function neutralizeInjectedText(text: string): string {
  const withoutFormat = stripFormatChars(text);
  return escapeTags(withoutFormat);
}

/** Return a teaching reason for the first unsafe fragment in an entry field. */
export function findUnsafeContent(field: string, text: string): string | undefined {
  const format = /\p{Cf}/u.exec(text);
  if (format !== null) {
    const codePoint = format[0].codePointAt(0) ?? 0;
    const code = `U+${codePoint.toString(16).toUpperCase().padStart(4, "0")}`;
    return `The entry ${field} contains an invisible Unicode format character (${code}); remove it and retry.`;
  }
  const tag = /<\s*\/?\s*[A-Za-z][A-Za-z0-9_-]+(?:\s[^<>\n]*)?\s*>/g.exec(text);
  if (tag !== null) {
    const fragment = tag[0];
    const sample = fragment.length > 60 ? `${fragment.slice(0, 57)}...` : fragment;
    return `The entry ${field} contains a tag-like fragment (${sample}); remove or escape its angle brackets, or move code examples to repository docs.`;
  }
  return undefined;
}
