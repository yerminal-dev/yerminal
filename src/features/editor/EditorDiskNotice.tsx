import type { EditorFileTab } from "./CodeWorkspace";

type EditorDiskNoticeProps = { tab: EditorFileTab; onReload?: (tabId: string) => void; onOverwrite?: (tabId: string) => void };

/** Bar above the editor while the open file and the disk disagree and the user has to decide. */
export function EditorDiskNotice({ tab, onReload, onOverwrite }: EditorDiskNoticeProps) {
  if (tab.diskState === "deleted") return <div className="editor-language-welcome" role="alert">
    <span>This file was deleted on disk. Your text is kept here. Save to create the file again.</span>
  </div>;
  if (tab.diskState !== "changed") return null;
  return <div className="editor-language-welcome" role="alert">
    <span>The file changed on disk. Your edits are kept here.</span>
    <button type="button" title="Replace your edits with the version on disk" disabled={tab.isSaving} onClick={() => onReload?.(tab.id)}>Reload</button>
    <button type="button" title="Replace the version on disk with your edits" disabled={tab.isSaving} onClick={() => onOverwrite?.(tab.id)}>Overwrite</button>
  </div>;
}
