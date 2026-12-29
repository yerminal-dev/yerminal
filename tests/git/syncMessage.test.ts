import { describe, expect, it } from "vitest";
import { maskUrlCredentials, summarizeGitMessage } from "../../src/features/git/syncMessage";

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

describe("summarizeGitMessage", () => {
  const pushed = [
    "remote: Resolving deltas: 100% (2/2), completed with 2 local objects.",
    "remote: This repository moved.",
    "To https://u:secret@host/org/repo.git",
    "   1a2b3c4..5d6e7f8  main -> main",
  ].join("\n");

  it("shows the branch summary of a successful push, not the server lines", () => {
    expect(summarizeGitMessage("Push", pushed)).toBe("Push: To https://***@host/org/repo.git · 1a2b3c4..5d6e7f8  main -> main");
  });

  it("keeps the reason lines of a failure", () => {
    const output = ["remote: Permission denied to someone.", "fatal: unable to access the repository", "hint: check your access", "done"].join("\n");
    expect(summarizeGitMessage("Push failed", output, { failed: true })).toBe("Push failed: remote: Permission denied to someone. · fatal: unable to access the repository");
  });
});
