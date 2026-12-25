import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { defaultInvokeResult, invokeMock, openEditorTool, openNotesAndEdit, registerAppFlowHooks, rootPath, seedWorkspace, tauriMocks, writeCalls, type InvokeArgs } from "./harness";
import App from "../../src/App";

registerAppFlowHooks();

const notesPath = `${rootPath}\\notes.txt`;
let disk = "disk baseline";

beforeEach(() => {
  disk = "disk baseline";
  // The same rule as the backend: a write whose expected content is not on disk is refused.
  invokeMock.mockImplementation(async (command: string, args?: InvokeArgs) => {
    if (command === "read_workspace_text_file") return disk;
    if (command === "write_workspace_text_file") {
      if (args?.expectedContent !== disk) throw "File changed on disk since it was opened. Reopen it to review the latest contents before saving.";
      disk = String(args?.content);
      return undefined;
    }
    return defaultInvokeResult(command, args);
  });
});

function emitFsChange(paths: string[]) {
  for (const [event, handler] of tauriMocks.listen.mock.calls) if (event === "workspace-fs-changed") handler({ payload: paths });
}
function focusWindow() {
  for (const [handler] of tauriMocks.onFocusChanged.mock.calls as unknown as Array<[(event: { payload: boolean }) => void]>) handler({ payload: true });
}
const readCount = () => invokeMock.mock.calls.filter(([command]) => command === "read_workspace_text_file").length;
async function openNotes(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("button", { name: /notes/ }));
  return screen.findByRole("textbox", { name: "Edit notes.txt" });
}
async function start(settings: Record<string, unknown> = {}) {
  const user = userEvent.setup();
  seedWorkspace(settings);
  render(<App />);
  openEditorTool();
  return user;
}

describe("open file changed on disk by another program", () => {
  it("reloads a tab without unsaved edits when the watcher reports the file", async () => {
    const user = await start();
    const editor = await openNotes(user);
    disk = "written elsewhere";
    act(() => emitFsChange([notesPath]));
    await waitFor(() => expect(editor).toHaveValue("written elsewhere"));
    expect(screen.getByText("All changes saved")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Reload" })).not.toBeInTheDocument();
  });

  it("checks open files when the window gets focus, without any watcher event", async () => {
    const user = await start();
    const editor = await openNotes(user);
    disk = "written while away";
    act(() => focusWindow());
    await waitFor(() => expect(editor).toHaveValue("written while away"));
  });

  it("keeps unsaved edits and offers Reload and Overwrite; Reload takes the disk version", async () => {
    const user = await start();
    const editor = await openNotesAndEdit(user, "my edit");
    disk = "written elsewhere";
    act(() => emitFsChange([notesPath]));
    const reload = await screen.findByRole("button", { name: "Reload" });
    expect(screen.getByRole("button", { name: "Overwrite" })).toBeInTheDocument();
    expect(editor).toHaveValue("my edit");
    await user.click(reload);
    await waitFor(() => expect(editor).toHaveValue("written elsewhere"));
    expect(screen.getByText("All changes saved")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Overwrite" })).not.toBeInTheDocument();
    expect(writeCalls()).toHaveLength(0);
  });

  it("offers the same choices when a save finds the conflict; Overwrite writes the edits", async () => {
    const user = await start();
    const editor = await openNotesAndEdit(user, "my edit");
    disk = "written elsewhere";
    fireEvent.keyDown(editor, { key: "s", ctrlKey: true });
    const overwrite = await screen.findByRole("button", { name: "Overwrite" });
    expect(screen.getByRole("button", { name: "Reload" })).toBeInTheDocument();
    expect(disk).toBe("written elsewhere");
    await user.click(overwrite);
    await screen.findByText("All changes saved");
    expect(disk).toBe("my edit");
    expect(screen.queryByRole("button", { name: "Overwrite" })).not.toBeInTheDocument();
  });

  it("does not treat the app's own save as an outside change", async () => {
    const user = await start();
    const editor = await openNotesAndEdit(user, "my edit");
    fireEvent.keyDown(editor, { key: "s", ctrlKey: true });
    await screen.findByText("All changes saved");
    await user.type(editor, " and more");
    const reads = readCount();
    act(() => emitFsChange([notesPath]));
    await waitFor(() => expect(readCount()).toBeGreaterThan(reads));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(screen.queryByRole("button", { name: "Reload" })).not.toBeInTheDocument();
    expect(editor).toHaveValue("my edit and more");
  });

  it("stops auto-save while the conflict is open", async () => {
    const user = await start({ autoSave: true });
    const editor = await openNotesAndEdit(user, "my edit");
    disk = "written elsewhere";
    act(() => emitFsChange([notesPath]));
    await screen.findByRole("button", { name: "Reload" });
    const writes = writeCalls().length;
    await user.type(editor, "!");
    expect(editor).toHaveValue("my edit!");
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1300)); });
    expect(writeCalls()).toHaveLength(writes);
    expect(disk).toBe("written elsewhere");
  });
});
