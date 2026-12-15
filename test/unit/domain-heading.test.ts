import { describe, expect, it } from "vitest";
import { renderDomainHeading, SELF_DOMAIN_HEADING } from "../../src/domain-heading.js";

describe("renderDomainHeading", () => {
  it("renders only the heading when no path is known", () => {
    expect(renderDomainHeading(SELF_DOMAIN_HEADING)).toBe("## domains/self");
  });

  it("renders the path as a quoted line below the heading", () => {
    expect(renderDomainHeading(SELF_DOMAIN_HEADING, "domains/self/abc/entries")).toBe(
      "## domains/self\n> domains/self/abc/entries",
    );
  });
});
