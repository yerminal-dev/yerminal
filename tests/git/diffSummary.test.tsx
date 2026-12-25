import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

const tauri = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: tauri.invoke, isTauri: () => true }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));

import { GitRepositoryChanges, type FileChange } from "../../src/features/git/GitRepositoryChanges";

const root = "/work/repo";
const info = { root, branch: "main", state: "clean" };

afterEach(() => cleanup());

describe("diff status bar summary", () => {
  it("reports the new counts after a file is staged", async () => {
    let status: FileChange[] = [{ path: "a.txt", kind: "modified", staged: false, unstaged: true }];
    tauri.invoke.mockReset();
    tauri.invoke.mockImplementation(async (command: string) => {
      if (command === "git_status") return status;
      if (command === "git_stage_file") { status = [{ path: "a.txt", kind: "modified", staged: true, unstaged: false }]; return undefined; }
      if (command === "git_remote_state") return { branch: "main", upstream: null, ahead: 0, behind: 0, hasRemote: false };
      return [];
    });
    const onDiffSummary = vi.fn();
    render(<GitRepositoryChanges repoInfo={info} refreshNonce={0} onBranchChanged={vi.fn()} onOpenDiff={vi.fn()} onOpenFile={vi.fn()} onOpenCommitFile={vi.fn()} onDiffSummary={onDiffSummary} onError={vi.fn()} />);
    await waitFor(() => expect(onDiffSummary).toHaveBeenLastCalledWith(root, "main · 0 staged · 1 changed"));

    await userEvent.setup().click(await screen.findByRole("button", { name: "Stage a.txt" }));

    await waitFor(() => expect(onDiffSummary).toHaveBeenLastCalledWith(root, "main · 1 staged · 0 changed"));
  });
});
