import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { defaultInvokeResult, invokeMock, openEditorTool, openNotesAndEdit, registerAppFlowHooks, seedWorkspace, tauriMocks, writeCalls, type InvokeArgs } from "./harness";
import App from "../../src/App";

registerAppFlowHooks();

const MISSING = "Workspace item no longer exists: The system cannot find the file specified. (os error 2)";
let disk: string | null = "disk baseline";
let folderExists = true;
let failContentWrite = false;

beforeEach(() => {
  disk = "disk baseline";
  folderExists = true;
  failContentWrite = false;
  // The backend's rules: only an empty file can be created, and a write must match what is on disk.
  invokeMock.mockImplementation(async (command: string, args?: InvokeArgs) => {
    if (command === "read_workspace_text_file") {
      if (disk === null) throw MISSING;
      return disk;
    }
    if (command === "write_workspace_text_file") {
      if (disk === null) {
        if (!folderExists || args?.content !== "" || args?.expectedContent !== "") throw MISSING;
        disk = "";
        return undefined;
      }
      if (args?.expectedContent !== disk) throw "File changed on disk since it was opened. Reopen it to review the latest contents before saving.";
      if (failContentWrite && args?.content !== "") throw "Cannot write file: no space left on device (os error 28)";
      disk = String(args?.content);
      return undefined;
    }
    return defaultInvokeResult(command, args);
  });
});

function focusWindow() {
  for (const [handler] of tauriMocks.onFocusChanged.mock.calls as unknown as Array<[(event: { payload: boolean }) => void]>) handler({ payload: true });
}
const save = (editor: HTMLElement) => fireEvent.keyDown(editor, { key: "s", ctrlKey: true });
const deletedMark = () => screen.findByLabelText("Deleted on disk");
async function start(settings: Record<string, unknown> = {}) {
  const user = userEvent.setup();
  seedWorkspace(settings);
  render(<App />);
  openEditorTool();
  return user;
}
async function openNotes(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("button", { name: /notes/ }));
  return screen.findByRole("textbox", { name: "Edit notes.txt" });
}

describe("open file deleted on disk", () => {
  it("marks the tab and the status bar, keeps the text, and creates the file again on save", async () => {
    const user = await start();
    const editor = await openNotes(user);
    disk = null;
    act(() => focusWindow());
    await deletedMark();
    expect(screen.getByText("Deleted on disk")).toBeInTheDocument();
    expect(screen.queryByText("All changes saved")).not.toBeInTheDocument();
    expect(editor).toHaveValue("disk baseline");
    save(editor);
    await screen.findByText("Created notes.txt again");
    await screen.findByText("All changes saved");
    expect(disk).toBe("disk baseline");
    expect(screen.queryByLabelText("Deleted on disk")).not.toBeInTheDocument();
  });

  it("creates the file again when only the save finds out that it is gone", async () => {
    const user = await start();
    const editor = await openNotesAndEdit(user, "my edit");
    disk = null;
    save(editor);
    await screen.findByText("Created notes.txt again");
    await screen.findByText("All changes saved");
    expect(disk).toBe("my edit");
    expect(screen.queryByText(/os error/)).not.toBeInTheDocument();
  });

  it("clears the mark when the file comes back", async () => {
    const user = await start();
    const editor = await openNotes(user);
    disk = null;
    act(() => focusWindow());
    await deletedMark();
    disk = "disk baseline";
    act(() => focusWindow());
    await screen.findByText("All changes saved");
    disk = null;
    act(() => focusWindow());
    await deletedMark();
    disk = "restored with other text";
    act(() => focusWindow());
    await waitFor(() => expect(editor).toHaveValue("restored with other text"));
    expect(screen.queryByLabelText("Deleted on disk")).not.toBeInTheDocument();
  });

  it("does not overwrite a file that came back with other text", async () => {
    const user = await start();
    const editor = await openNotesAndEdit(user, "my edit");
    disk = null;
    act(() => focusWindow());
    await deletedMark();
    disk = "written elsewhere";
    save(editor);
    await screen.findByRole("button", { name: "Overwrite" });
    expect(disk).toBe("written elsewhere");
    expect(editor).toHaveValue("my edit");
  });

  it("never creates the file again from auto-save", async () => {
    const user = await start({ autoSave: true });
    const editor = await openNotes(user);
    disk = null;
    await user.clear(editor);
    await user.type(editor, "my edit");
    expect(editor).toHaveValue("my edit");
    await waitFor(() => expect(writeCalls().length).toBeGreaterThan(0), { timeout: 3000 });
    await deletedMark();
    expect(disk).toBeNull();
    expect(screen.queryByText(/os error/)).not.toBeInTheDocument();
  });

  it("explains a missing folder without the operating system's text", async () => {
    const user = await start();
    const editor = await openNotesAndEdit(user, "my edit");
    disk = null;
    folderExists = false;
    save(editor);
    await screen.findByText(/The folder of this file no longer exists/);
    await deletedMark();
    expect(screen.queryByText(/os error/)).not.toBeInTheDocument();
    expect(editor).toHaveValue("my edit");
  });

  it("keeps the text unsaved when the new file could be created but not filled", async () => {
    disk = "first\r\nsecond";
    const user = await start();
    const editor = await openNotes(user);
    disk = null;
    act(() => focusWindow());
    await deletedMark();
    failContentWrite = true;
    save(editor);
    await screen.findByText(/no space left/);
    act(() => focusWindow());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(editor).toHaveValue("first\nsecond");
    expect(disk).toBe("");
    failContentWrite = false;
    save(editor);
    await screen.findByText("All changes saved");
    // The line endings of the deleted file survive the failed attempt.
    expect(disk).toBe("first\r\nsecond");
  });

  it("says in plain words that a file to open is gone", async () => {
    const user = await start();
    disk = null;
    await user.click(await screen.findByRole("button", { name: /notes/ }));
    await screen.findByText("This file no longer exists on disk.");
    expect(screen.queryByText(/os error/)).not.toBeInTheDocument();
  });
});
