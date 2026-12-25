import { createPortal } from "react-dom";
import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { PointerMenu, type PointerMenuItem, type PointerMenuTarget } from "../workspace/PointerMenu";
import { PublishRemoteDialog, type GithubAccount, type PublishChoice } from "./PublishRemoteDialog";
import { suggestRepoName } from "./remoteUrl";
import { maskUrlCredentials, summarizeGitMessage as summarize } from "./syncMessage";
import "./git-sync.css";

type RemoteState = { branch: string | null; upstream: string | null; ahead: number; behind: number; hasRemote: boolean };
type Operation = "fetch" | "pull" | "push";

type Props = {
  repoPath: string;
  /** Changes whenever the parent refreshed the repository, so ahead/behind stays current. */
  refreshKey: number;
  onChanged: () => void;
  onError: (message: string) => void;
  /** Reports the ahead count so the repository header can show it. */
  onAheadChange?: (ahead: number) => void;
  /** Items that do not need a remote: they stay in the menu even without one. */
  onNewBranch?: () => void;
  onRefresh?: () => void;
  view?: "list" | "tree";
  onViewChange?: (view: "list" | "tree") => void;
  /** Asks to discard every unstaged change; absent when there is nothing to discard. */
  onDiscardAll?: () => void;
  /** Where the not-published card renders (the repository body, outside the narrow action row). */
  publishSlot?: HTMLElement | null;
};

/**
 * Remote toolbar of a repository: Push (or Publish) and Pull stay visible with their counts;
 * Fetch, New branch, Refresh and the list/tree switch live in the ⋯ menu.
 * Without any remote, Publish also appears and asks for a remote URL before it adds the remote and pushes.
 */
export function SyncBar({ repoPath, refreshKey, onChanged, onError, onAheadChange, onNewBranch, onRefresh, view = "list", onViewChange, onDiscardAll, publishSlot }: Props) {
  const [state, setState] = useState<RemoteState | null>(null);
  const [busy, setBusy] = useState<Operation | null>(null);
  const [failure, setFailure] = useState<{ label: string; output: string } | null>(null);
  const [showOutput, setShowOutput] = useState(false);
  const [menu, setMenu] = useState<PointerMenuTarget | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [account, setAccount] = useState<GithubAccount | null>(null);
  const moreRef = useRef<HTMLButtonElement>(null);

  const load = useCallback(async () => {
    try {
      const next = await invoke<RemoteState | undefined>("git_remote_state", { path: repoPath });
      setState(next && typeof next === "object" ? next : null);
    } catch {
      setState(null);
    }
  }, [repoPath]);

  useEffect(() => { void load(); }, [load, refreshKey]);
  useEffect(() => { onAheadChange?.(state?.ahead ?? 0); }, [state?.ahead, onAheadChange]);

  // On the window, because a click on the output text takes the focus off the Close button.
  const outputOpen = failure !== null && showOutput;
  useEffect(() => {
    if (!outputOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setShowOutput(false);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [outputOpen]);

  const run = async (operation: Operation) => {
    if (busy) return;
    setFailure(null);
    setBusy(operation);
    const label = operation === "fetch" ? "Fetch" : operation === "pull" ? "Pull" : state?.upstream ? "Push" : "Publish";
    try {
      const message = await invoke<string>(`git_${operation}`, { path: repoPath });
      onError(summarize(label, message));
    } catch (reason) {
      setFailure({ label: `${label} failed`, output: maskUrlCredentials(String(reason)) });
      onError(summarize(`${label} failed`, String(reason), { failed: true }));
    } finally {
      setBusy(null);
      await load();
      onChanged();
    }
  };

  /** Opens the Publish dialog and reads the GitHub CLI state for it. A missing or unreadable state means "not available". */
  const openPublish = () => {
    setAccount(null);
    setPublishing(true);
    invoke<GithubAccount | undefined>("git_github_status")
      .then((next) => setAccount(next && typeof next === "object" ? next : { installed: false, loggedIn: false, login: null }))
      .catch(() => setAccount({ installed: false, loggedIn: false, login: null }));
  };

  /** Creates the GitHub repository or adds the typed remote, then publishes the branch in one backend call. The dialog closes either way; a failure keeps what the backend says was done. */
  const publishNew = async (choice: PublishChoice) => {
    setPublishing(false);
    if (busy) return;
    setFailure(null);
    setBusy("push");
    try {
      const message = choice.kind === "github"
        ? await invoke<string>("git_create_github_repo", { path: repoPath, name: choice.name, public: choice.public })
        : await invoke<string>("git_add_remote_publish", { path: repoPath, name: choice.name, url: choice.url });
      onError(summarize("Publish", message));
    } catch (reason) {
      setFailure({ label: "Publish failed", output: maskUrlCredentials(String(reason)) });
      onError(summarize("Publish failed", String(reason), { failed: true }));
    } finally {
      setBusy(null);
      await load();
      onChanged();
    }
  };

  const closeMenu = useCallback(() => {
    setMenu(null);
    moreRef.current?.focus();
  }, []);

  const openMenu = () => {
    const rect = moreRef.current?.getBoundingClientRect();
    const hasRemote = Boolean(state?.hasRemote);
    const detached = state?.branch === null;
    const published = state?.upstream != null;
    const items: PointerMenuItem[] = [];
    if (state && !hasRemote) {
      items.push({ label: "Publish branch…", onSelect: openPublish, disabled: busy !== null || detached });
    }
    if (hasRemote) {
      items.push({ label: busy === "fetch" ? "Fetching…" : "Fetch", onSelect: () => void run("fetch"), disabled: busy !== null });
      items.push({ label: busy === "pull" ? "Pulling…" : `Pull ↓${state?.behind ?? 0}`, onSelect: () => void run("pull"), disabled: busy !== null || detached || !published });
    }
    items.push({ label: "New branch…", onSelect: () => onNewBranch?.(), separatorBefore: items.length > 0 });
    items.push({ label: "Refresh", onSelect: () => onRefresh?.() });
    if (onDiscardAll) items.push({ label: "Discard all changes…", onSelect: onDiscardAll, separatorBefore: true });
    items.push({ label: view === "list" ? "✓ List view" : "List view", onSelect: () => onViewChange?.("list"), separatorBefore: true });
    items.push({ label: view === "tree" ? "✓ Tree view" : "Tree view", onSelect: () => onViewChange?.("tree") });
    setMenu({ x: rect?.left ?? 0, y: (rect?.bottom ?? 0) + 4, label: "Git actions", items });
  };

  const loadingOrUnknown = state === null;
  const hasRemote = Boolean(state?.hasRemote);
  const detached = state?.branch === null;
  const published = state?.upstream != null;

  // Push (or Publish) and Pull are always shown (disabled while loading/unknown or unavailable).
  const publishCard = Boolean(publishSlot && state?.branch && !published);
  const showPushOrPublish = !publishCard;
  const isPush = loadingOrUnknown || published;
  const nothingToPush = published && (state?.ahead ?? 0) === 0;
  const pushDisabled = loadingOrUnknown || busy !== null || detached || nothingToPush;
  const pullDisabled = loadingOrUnknown || !hasRemote || !published || detached || busy !== null;

  return <div className="sync-bar" role="group" aria-label="Remote sync">
    {showPushOrPublish && <button type="button" className="sync-button primary" aria-label={isPush ? "Push to remote" : "Publish branch"} title={loadingOrUnknown ? "Push to remote" : published ? `Push to ${state?.upstream}` : hasRemote ? "Publish this branch to the remote" : "Add a remote and publish this branch"} disabled={pushDisabled} onClick={() => (hasRemote ? void run("push") : openPublish())}>
      <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M12 20V7M6 12l6-6 6 6" /></svg>
      <span>{busy === "push" ? (published ? "Pushing…" : "Publishing…") : isPush ? "Push" : "Publish"}</span>
      {published && <small className="sync-count" aria-label={`${state?.ahead ?? 0} commits to push`}>{state?.ahead ?? 0}</small>}
    </button>}
    <button type="button" className="sync-button sync-pull" aria-label="Pull from remote" title={published && hasRemote ? `Pull from ${state?.upstream}` : "Pull from remote"} disabled={pullDisabled} onClick={() => void run("pull")}>
      <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M12 4v13M6 12l6 6 6-6" /></svg>
      <span>{busy === "pull" ? "Pulling…" : "Pull"}</span>
      {published && <small className="sync-count" aria-label={`${state?.behind ?? 0} commits to pull`}>{state?.behind ?? 0}</small>}
    </button>
    <button ref={moreRef} type="button" className="sync-button sync-more" aria-label="More actions" title="More actions" aria-haspopup="menu" aria-expanded={menu !== null} onClick={openMenu}>
      <svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor"><circle cx="5" cy="12" r="1.6" /><circle cx="12" cy="12" r="1.6" /><circle cx="19" cy="12" r="1.6" /></svg>
    </button>
    {publishCard && publishSlot && createPortal(<div className="publish-card"><span className="publish-card-title">{state?.branch} is not on a remote</span><button type="button" className="publish-card-button" disabled={busy !== null} onClick={() => (hasRemote ? void run("push") : openPublish())}><svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M7 18a4 4 0 0 1-.5-7.97A6 6 0 0 1 18 9a4.5 4.5 0 0 1 0 9zM12 16V9m-3 3 3-3 3 3" /></svg>Publish branch</button></div>, publishSlot)}
    {failure && <button type="button" className="sync-button sync-output" onClick={() => setShowOutput(true)} title="Show the full Git output"><span>Show output</span></button>}
    {failure && showOutput && createPortal(<div className="git-confirm-backdrop" onMouseDown={() => setShowOutput(false)}>
      <section className="git-confirm-dialog" role="dialog" aria-modal="true" aria-label="Git output" onMouseDown={(event) => event.stopPropagation()}>
        <div className="git-confirm-heading"><div><h2>{failure.label}</h2></div></div>
        <pre className="git-output">{failure.output}</pre>
        <footer><button type="button" autoFocus onClick={() => setShowOutput(false)}>Close</button></footer>
      </section></div>, document.body)}
    <PointerMenu target={menu} onClose={closeMenu} />
    {publishing && state?.branch && <PublishRemoteDialog branch={state.branch} defaultRepoName={suggestRepoName(repoPath.split(/[\\/]/).filter(Boolean).pop() ?? "")} account={account} onSubmit={(choice) => void publishNew(choice)} onCancel={() => setPublishing(false)} />}
  </div>;
}
