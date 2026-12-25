import { describe, expect, it } from "vitest";
import { maskUrlCredentials } from "../../src/features/git/syncMessage";

describe("maskUrlCredentials", () => {
  it.each([
    ["https://u:p@ss@host/org/repo.git", "https://***@host/org/repo.git"],
    ["https://u:p@s@s@host", "https://***@host"],
    ["https://token@host/repo and ssh://git:x@other/repo", "https://***@host/repo and ssh://***@other/repo"],
  ])("hides the whole user and password part of %s", (text, expected) => {
    expect(maskUrlCredentials(text)).toBe(expected);
  });

  it.each(["https://host/a@b", "https://host:8080/a@b/c@d.git", "git@host:org/repo.git", "https://host/x mail me@host"])("leaves %s alone", (text) => {
    expect(maskUrlCredentials(text)).toBe(text);
  });

  it("keeps an @ in the path when there are credentials too", () => {
    expect(maskUrlCredentials("https://u:p@ss@host/a@b")).toBe("https://***@host/a@b");
  });
});
