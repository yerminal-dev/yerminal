import { describe, expect, it } from "vitest";
import { displayPath, shortFolderPath } from "../../src/features/terminal/displayPath";
import { readTerminalSessions } from "../../src/features/terminal/terminalSessionStore";

describe("displayPath", () => {
  it("strips the verbatim prefix from drive and UNC paths", () => {
    expect(displayPath("\\\\?\\C:\\repo\\.github")).toBe("C:\\repo\\.github");
    expect(displayPath("\\\\?\\UNC\\server\\share\\dir")).toBe("\\\\server\\share\\dir");
  });
  it("leaves plain, empty and missing paths alone", () => {
    expect(displayPath("C:\\repo")).toBe("C:\\repo");
    expect(displayPath("/home/u")).toBe("/home/u");
    expect(displayPath("")).toBe("");
    expect(displayPath(null)).toBeNull();
  });
  it("cleans saved sessions when they are read", () => {
    const saved = { workspaces: { w: [{ name: "T", groupId: "g", shell: "powershell", workingDirectory: "\\\\?\\C:\\repo\\.github", active: true }] } };
    const read = readTerminalSessions({ getItem: () => JSON.stringify(saved) });
    expect(read.workspaces.w[0].workingDirectory).toBe("C:\\repo\\.github");
  });
});

describe("shortFolderPath", () => {
  it("uses the separator of a POSIX path", () => {
    expect(shortFolderPath("/home/u/project")).toBe("\u2026/project");
    expect(shortFolderPath("/home/u/project/")).toBe("\u2026/project");
    expect(shortFolderPath("/home/u/a\\b")).toBe("\u2026/a\\b");
    expect(shortFolderPath("/")).toBe("/");
  });
  it("keeps the backslash for Windows paths", () => {
    expect(shortFolderPath("C:\\dev\\project")).toBe("\u2026\\project");
    expect(shortFolderPath("C:/dev/project")).toBe("\u2026\\project");
    expect(shortFolderPath("\\\\server\\share\\dir")).toBe("\u2026\\dir");
  });
});
