import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode, type RefObject } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { TerminalSession } from "../terminalTypes";
import type { TerminalLayoutMode } from "../space/spaceTypes";
import { readSpaceDoc, writeSpaceDoc } from "../space/spaceStorage";
import { getTerminalPreviewLines, isTerminalActive, publishTerminalLines, subscribeTerminalPreview, terminalActivityExpiresAt } from "../space/spacePreviewStore";
import { readTerminalBuffer, terminalBufferLineCount } from "../space/terminalScreens";
import { setSpaceNavigation } from "../space/spaceNavigation";
import { setSpaceLook } from "../space/spaceViewStore";
import { clearTerminalAttention, markTerminalAttention, useTerminalAttentionIds } from "../terminalAttentionStore";
import { buildOrbitCards, minimizeIdle, resolveOrbitUngroupedId, type OrbitGroupRef } from "./orbitCards";
import { parseOrbitPrompt, sameOrbitPrompt, type OrbitPrompt } from "./orbitChoices";
import { readOrbitPrefs, writeOrbitPrefs } from "./orbitPrefs";
import { createOrbitEngine } from "./orbitEngine";
import type { OrbitCardData, OrbitChoice, OrbitEngine, OrbitPrefs } from "./orbitTypes";
import { OrbitView } from "./OrbitView";

type ModeArgs = {
  workspaceId: string;
  groups: readonly { id: string; terminalIds: readonly string[] }[];
  activeGroupId: string;
  onModeState: (mode: TerminalLayoutMode, setMode: (mode: TerminalLayoutMode) => void, workspaceId: string) => void;
};

/** Reads and saves the Split/Free mode from the existing space document without mounting the old space view. */
export function useTerminalLayoutMode({ workspaceId, groups, activeGroupId, onModeState }: ModeArgs) {
  const onModeStateRef = useRef(onModeState);
  onModeStateRef.current = onModeState;
  const [state, setState] = useState(() => ({ workspaceId, doc: readSpaceDoc(workspaceId, groups, activeGroupId) }));
  if (state.workspaceId !== workspaceId) setState({ workspaceId, doc: readSpaceDoc(workspaceId, groups, activeGroupId) });
  const mode = state.workspaceId === workspaceId ? state.doc.mode : readSpaceDoc(workspaceId, groups, activeGroupId).mode;
  const setMode = useCallback((next: TerminalLayoutMode) => {
    setState((current) => {
      if (current.workspaceId !== workspaceId || current.doc.mode === next) return current;
      return { ...current, doc: { ...current.doc, mode: next } };
    });
  }, [workspaceId]);
  useEffect(() => {
    if (workspaceId) writeSpaceDoc(workspaceId, state.doc);
  }, [workspaceId, state.doc]);
  useEffect(() => {
    onModeStateRef.current?.(mode, setMode, workspaceId);
  }, [mode, setMode, workspaceId]);
  return { mode, setMode };
}

function sameChoices(first: readonly OrbitChoice[], second: readonly OrbitChoice[]): boolean {
  if (first.length !== second.length) return false;
  for (let index = 0; index < first.length; index += 1) {
    if (first[index].label !== second[index].label || first[index].input !== second[index].input) return false;
  }
  return true;
}

function sameCard(first: OrbitCardData, second: OrbitCardData): boolean {
  return first.id === second.id && first.name === second.name && first.role === second.role
    && first.status === second.status && first.time === second.time && first.task === second.task
    && first.lineCount === second.lineCount && first.parentId === second.parentId
    && first.parentName === second.parentName && first.satellite === second.satellite
    && first.context === second.context && first.childCount === second.childCount && first.minimized === second.minimized
    && first.groupId === second.groupId
    && sameChoices(first.choices, second.choices);
}

function mergeCards(previous: readonly OrbitCardData[], next: readonly OrbitCardData[]): { cards: readonly OrbitCardData[]; changed: boolean } {
  const byId = new Map(previous.map((card) => [card.id, card]));
  let changed = previous.length !== next.length;
  const merged = next.map((card, index) => {
    const old = byId.get(card.id);
    if (old && sameCard(old, card)) {
      if (previous[index] !== old) changed = true;
      return old;
    }
    changed = true;
    return card;
  });
  return { cards: changed ? merged : previous, changed };
}

function pageHidden(): boolean {
  return typeof document !== "undefined" && document.visibilityState === "hidden";
}

type WorkspaceArgs = {
  active: boolean;
  workspaceId: string;
  terminals: readonly TerminalSession[];
  groups?: readonly OrbitGroupRef[];
  restoring: boolean;
  surfaceRef: RefObject<HTMLDivElement | null>;
  editingTerminalId: string | null;
  terminalNameDraft: string;
  nameInputRef: RefObject<HTMLInputElement | null>;
  onBeginRename?: (terminal: TerminalSession) => void;
  onChangeRenameDraft: (value: string) => void;
  onSaveRename: () => void;
  onCancelRename: () => void;
  onRenameTerminalGroup?: (workspaceId: string, groupId: string, name: string) => void;
  onLinkHint?: (message: string) => void;
  openPaneMenu: (terminal: TerminalSession, event: ReactMouseEvent) => void;
};

export function useOrbitWorkspace(args: WorkspaceArgs): { openId: string | null; view: ReactNode } {
  const { active, workspaceId, terminals, groups, restoring, surfaceRef, editingTerminalId, terminalNameDraft, nameInputRef, onBeginRename, onChangeRenameDraft, onSaveRename, onCancelRename, onRenameTerminalGroup, onLinkHint, openPaneMenu } = args;
  const attentionIds = useTerminalAttentionIds();
  const [prefsState, setPrefsState] = useState(() => ({ workspaceId, prefs: readOrbitPrefs(workspaceId) }));
  const prefs = prefsState.workspaceId === workspaceId ? prefsState.prefs : readOrbitPrefs(workspaceId);
  const [openState, setOpenState] = useState<{ workspaceId: string; id: string | null }>(() => ({ workspaceId, id: null }));
  const openId = openState.workspaceId === workspaceId ? openState.id : null;
  const setOpenId = useCallback((id: string | null) => setOpenState({ workspaceId, id }), [workspaceId]);
  const setPrefs = useCallback((update: (current: OrbitPrefs) => OrbitPrefs) => {
    setPrefsState((current) => {
      const base = current.workspaceId === workspaceId ? current.prefs : readOrbitPrefs(workspaceId);
      const next = update(base);
      if (next === base) return current.workspaceId === workspaceId ? current : { workspaceId, prefs: base };
      return { workspaceId, prefs: next };
    });
  }, [workspaceId]);
  const engineRef = useRef<{ workspaceId: string; engine: OrbitEngine } | null>(null);
  if (!engineRef.current || engineRef.current.workspaceId !== workspaceId) engineRef.current = { workspaceId, engine: createOrbitEngine() };
  const engine = engineRef.current.engine;
  const terminalsRef = useRef(terminals);
  const groupsRef = useRef(groups);
  const attentionRef = useRef(attentionIds);
  const prefsRef = useRef(prefs);
  const onLinkHintRef = useRef(onLinkHint);
  const onBeginRenameRef = useRef(onBeginRename);
  terminalsRef.current = terminals;
  groupsRef.current = groups;
  attentionRef.current = attentionIds;
  prefsRef.current = prefs;
  onLinkHintRef.current = onLinkHint;
  onBeginRenameRef.current = onBeginRename;

  const [cards, setCards] = useState<readonly OrbitCardData[]>(() => {
    const now = Date.now();
    return buildOrbitCards({ terminals, groups, attentionIds, minimizedIds: prefs.minimizedIds, linesOf: getTerminalPreviewLines, lineCountOf: terminalBufferLineCount, now, isActive: (id) => id !== openId && isTerminalActive(id, now) });
  });
  const openIdRef = useRef(openId);
  openIdRef.current = openId;
  const answeredRef = useRef(new Map<string, OrbitPrompt>());
  const cardsRef = useRef(cards);
  cardsRef.current = cards;
  const previewTimerRef = useRef<number | null>(null);
  const lastLiveBuildRef = useRef(0);
  const liveDirtyRef = useRef(false);
  const activityTimerRef = useRef<number | null>(null);
  const activityExpiryRef = useRef<number | null>(null);
  const rebuildRef = useRef<() => void>(() => {});
  const clearActivityTimer = useCallback(() => {
    if (activityTimerRef.current !== null) {
      window.clearTimeout(activityTimerRef.current);
      activityTimerRef.current = null;
    }
    activityExpiryRef.current = null;
  }, []);
  const syncActivityTimer = useCallback((now: number) => {
    if (pageHidden()) { clearActivityTimer(); return; }
    let earliest: number | null = null;
    for (const terminal of terminalsRef.current) {
      if (terminal.id === openIdRef.current || !isTerminalActive(terminal.id, now)) continue;
      const expires = terminalActivityExpiresAt(terminal.id);
      if (expires !== null && (earliest === null || expires < earliest)) earliest = expires;
    }
    if (earliest === null) { clearActivityTimer(); return; }
    if (activityTimerRef.current !== null && activityExpiryRef.current === earliest) return;
    if (activityTimerRef.current !== null) window.clearTimeout(activityTimerRef.current);
    activityExpiryRef.current = earliest;
    activityTimerRef.current = window.setTimeout(() => {
      activityTimerRef.current = null; activityExpiryRef.current = null; rebuildRef.current();
    }, Math.max(1, earliest - now));
  }, [clearActivityTimer]);
  const rebuildCards = useCallback(() => {
    if (pageHidden()) { liveDirtyRef.current = true; return; }
    const now = Date.now();
    let next = buildOrbitCards({
      terminals: terminalsRef.current, groups: groupsRef.current, attentionIds: attentionRef.current, minimizedIds: prefsRef.current.minimizedIds,
      linesOf: getTerminalPreviewLines, lineCountOf: terminalBufferLineCount, now,
      isActive: (id) => id !== openIdRef.current && isTerminalActive(id, now),
    });
    for (const [id, lock] of [...answeredRef.current]) {
      const snapshot = readTerminalBuffer(id);
      const live = snapshot ? parseOrbitPrompt(snapshot.lines) : null;
      if (!live || !sameOrbitPrompt(live, lock)) { answeredRef.current.delete(id); continue; }
      next = next.map((card) => card.id === id && card.choices.length > 0 ? { ...card, choices: [] } : card);
    }
    const merged = mergeCards(cardsRef.current, next);
    if (merged.changed) { cardsRef.current = merged.cards; setCards(merged.cards); }
    syncActivityTimer(now);
  }, [syncActivityTimer]);
  rebuildRef.current = rebuildCards;
  const flushLive = useCallback(() => {
    previewTimerRef.current = null;
    if (pageHidden()) { liveDirtyRef.current = true; return; }
    liveDirtyRef.current = false;
    lastLiveBuildRef.current = Date.now();
    rebuildCards();
  }, [rebuildCards]);
  const scheduleLive = useCallback(() => {
    liveDirtyRef.current = true;
    if (pageHidden() || previewTimerRef.current !== null) return;
    const wait = Math.max(0, 250 - (Date.now() - lastLiveBuildRef.current));
    previewTimerRef.current = window.setTimeout(flushLive, wait);
  }, [flushLive]);
  const rebuildNow = useCallback(() => {
    liveDirtyRef.current = true;
    if (pageHidden()) return;
    if (previewTimerRef.current !== null) {
      window.clearTimeout(previewTimerRef.current);
      previewTimerRef.current = null;
    }
    liveDirtyRef.current = false;
    lastLiveBuildRef.current = Date.now();
    rebuildCards();
  }, [rebuildCards]);

  const updatePrefs = useCallback((next: OrbitPrefs) => setPrefs(() => next), [setPrefs]);
  const openTerminal = useCallback((id: string) => {
    if (!terminalsRef.current.some((terminal) => terminal.id === id)) return;
    clearTerminalAttention(id);
    setPrefs((current) => current.minimizedIds.includes(id)
      ? { ...current, minimizedIds: current.minimizedIds.filter((item) => item !== id) }
      : current);
    setOpenId(id);
  }, [setPrefs, setOpenId]);
  const closeDialog = useCallback(() => {
    if (openId) {
      const snapshot = readTerminalBuffer(openId), live = snapshot ? parseOrbitPrompt(snapshot.lines) : null, answered = answeredRef.current.get(openId);
      if (live && (!answered || !sameOrbitPrompt(live, answered))) markTerminalAttention(openId);
      else if (live && answered) clearTerminalAttention(openId);
    }
    setOpenId(null);
  }, [openId, setOpenId]);
  const toggleIdle = useCallback(() => {
    const next = minimizeIdle(cardsRef.current);
    setPrefs((current) => ({ ...current, minimizedIds: next }));
  }, [setPrefs]);
  const onChoice = useCallback((id: string, choice: OrbitChoice) => {
    if (answeredRef.current.has(id)) return;
    const snapshot = readTerminalBuffer(id);
    const livePrompt = snapshot ? parseOrbitPrompt(snapshot.lines) : null;
    const card = cardsRef.current.find((item) => item.id === id);
    if (!snapshot) return;
    const shown: OrbitPrompt | null = card && card.status === "waiting" && card.choices.length >= 2
      ? { context: card.context ?? "", question: card.task, choices: card.choices }
      : null;
    if (!livePrompt || !shown || !sameOrbitPrompt(livePrompt, shown)) {
      publishTerminalLines(id, snapshot.lines.slice(-32));
      rebuildNow();
      return;
    }
    const option = livePrompt.choices.find((item) => item.input === choice.input && item.label === choice.label);
    if (!option) return;
    answeredRef.current.set(id, livePrompt);
    const hiddenCards = cardsRef.current.map((item) => item.id === id ? { ...item, choices: [] } : item);
    cardsRef.current = hiddenCards;
    setCards(hiddenCards);
    clearTerminalAttention(id);
    void invoke("write_terminal", { sessionId: id, data: option.input }).catch((error: unknown) => {
      answeredRef.current.delete(id);
      rebuildNow();
      onLinkHintRef.current?.(`Could not send choice: ${String(error)}`);
    });
  }, [rebuildNow]);
  const onCardMenu = useCallback((id: string, event: ReactMouseEvent) => {
    const terminal = terminalsRef.current.find((item) => item.id === id);
    if (terminal) openPaneMenu(terminal, event);
  }, [openPaneMenu]);
  const onBeginRenameById = useCallback((id: string) => {
    const terminal = terminalsRef.current.find((item) => item.id === id);
    if (terminal) onBeginRenameRef.current?.(terminal);
  }, []);
  const onRenameGroupRef = useRef(onRenameTerminalGroup);
  onRenameGroupRef.current = onRenameTerminalGroup;
  const onRenameGroup = useCallback((groupId: string, name: string) => {
    if (!workspaceId) return;
    onRenameGroupRef.current?.(workspaceId, groupId, name);
  }, [workspaceId]);

  useEffect(() => {
    if (prefsState.workspaceId === workspaceId) return;
    setPrefsState({ workspaceId, prefs: readOrbitPrefs(workspaceId) });
    setOpenState({ workspaceId, id: null });
  }, [workspaceId, prefsState.workspaceId]);
  useEffect(() => {
    if (workspaceId) writeOrbitPrefs(workspaceId, prefs);
  }, [workspaceId, prefs]);
  useEffect(() => {
    if (restoring || !workspaceId) return;
    const present = new Set(terminals.map((terminal) => terminal.id));
    setPrefs((current) => {
      const next = current.minimizedIds.filter((id) => present.has(id));
      return next.length === current.minimizedIds.length ? current : { ...current, minimizedIds: next };
    });
  }, [terminals, restoring, workspaceId, setPrefs]);
  useEffect(() => {
    if (openId && !terminals.some((terminal) => terminal.id === openId)) setOpenId(null);
  }, [openId, terminals, setOpenId]);
  useEffect(() => {
    if (!active || !editingTerminalId || editingTerminalId === openId) return;
    if (!terminals.some((terminal) => terminal.id === editingTerminalId)) return;
    openTerminal(editingTerminalId);
  }, [active, editingTerminalId, openId, terminals, openTerminal]);
  useEffect(() => {
    if (!active) return;
    setSpaceNavigation({ workspaceId, flyToTerminal: openTerminal, fitGroup: () => {} });
    return () => setSpaceNavigation(null);
  }, [active, workspaceId, openTerminal]);
  useEffect(() => {
    if (!active) { setSpaceLook(null); return; }
    setSpaceLook(openId ? { workspaceId, selectedId: openId, selectedNearOnScreen: true } : null);
  }, [active, workspaceId, openId]);
  useEffect(() => () => setSpaceLook(null), []);

  const dialogHostRef = useRef<HTMLDivElement>(null);
  const movedHostRef = useRef<{ id: string; host: HTMLElement; home: HTMLElement } | null>(null);
  const moveHost = useCallback(() => {
    if (!active) { movedHostRef.current = null; return; }
    const moved = movedHostRef.current;
    if (moved && moved.id !== openId) {
      if (moved.home.isConnected) moved.home.appendChild(moved.host);
      movedHostRef.current = null;
    }
    if (!openId) return;
    const root = surfaceRef.current;
    const target = dialogHostRef.current;
    if (!root || !target) return;
    if (movedHostRef.current?.id === openId) {
      if (movedHostRef.current.host.parentNode !== target) target.appendChild(movedHostRef.current.host);
      return;
    }
    const park = Array.from(root.querySelectorAll<HTMLElement>("[data-orbit-parking]")).find((element) => element.dataset.orbitParking === openId) ?? null;
    const home = park?.firstElementChild as HTMLElement | null;
    const host = home?.firstElementChild as HTMLElement | null;
    if (!home || !host) return;
    target.appendChild(host);
    movedHostRef.current = { id: openId, host, home };
  }, [active, openId, surfaceRef]);
  useLayoutEffect(() => { moveHost(); }, [moveHost, terminals]);
  useEffect(() => {
    moveHost();
    const raf = requestAnimationFrame(moveHost);
    return () => cancelAnimationFrame(raf);
  }, [moveHost, terminals]);

  const terminalKey = terminals.map((terminal) => [
    terminal.id, terminal.name, terminal.profileId ?? "", terminal.shellLabel, terminal.parentId ?? "",
    terminal.parentName ?? "", terminal.openedAt ?? "", terminal.exited ? 1 : 0, terminal.agentStatus ?? "", terminal.agentReport ?? "",
  ].join("\u0001")).join("\u0002");
  const groupKey = (groups ?? []).map((group) => `${group.id}\u0001${group.name ?? ""}\u0001${group.terminalIds.join("\u0003")}`).join("\u0002");
  useEffect(() => {
    if (active) rebuildNow();
  }, [active, workspaceId, terminalKey, groupKey, prefs.minimizedIds, openId, rebuildNow]);
  useEffect(() => {
    if (!active) { clearActivityTimer(); return; }
    syncActivityTimer(Date.now());
    return () => clearActivityTimer();
  }, [active, clearActivityTimer, syncActivityTimer]);
  useEffect(() => {
    if (active) syncActivityTimer(Date.now());
  }, [active, openId, syncActivityTimer]);
  useEffect(() => {
    if (active) scheduleLive();
  }, [active, attentionIds, scheduleLive]);
  useEffect(() => {
    if (!active) return;
    return subscribeTerminalPreview(scheduleLive);
  }, [active, scheduleLive]);
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => { if (!pageHidden()) scheduleLive(); }, 30_000);
    return () => window.clearInterval(timer);
  }, [active, scheduleLive]);
  useEffect(() => {
    if (!active) return;
    const onVisibility = () => {
      if (pageHidden()) {
        if (previewTimerRef.current !== null) {
          window.clearTimeout(previewTimerRef.current);
          previewTimerRef.current = null;
        }
        clearActivityTimer();
        liveDirtyRef.current = true;
        return;
      }
      if (liveDirtyRef.current) scheduleLive();
      syncActivityTimer(Date.now());
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      if (previewTimerRef.current !== null) {
        window.clearTimeout(previewTimerRef.current);
        previewTimerRef.current = null;
      }
      clearActivityTimer();
    };
  }, [active, scheduleLive, clearActivityTimer, syncActivityTimer]);

  const groupNames: Record<string, string> = {};
  const ungroupedGroupId = groups ? resolveOrbitUngroupedId(groups) : undefined;
  if (groups && ungroupedGroupId) {
    for (const group of groups) groupNames[group.id] = group.name ?? "";
    groupNames[ungroupedGroupId] = "Ungrouped";
  }
  const rename = editingTerminalId && openId === editingTerminalId
    ? { id: editingTerminalId, draft: terminalNameDraft, inputRef: nameInputRef, onChange: onChangeRenameDraft, onSave: onSaveRename, onCancel: onCancelRename }
    : undefined;
  const view = <OrbitView
    cards={cards}
    groupNames={groupNames}
    ungroupedGroupId={ungroupedGroupId}
    engine={engine}
    prefs={prefs}
    openId={openId}
    onOpen={openTerminal}
    onCloseDialog={closeDialog}
    onPrefsChange={updatePrefs}
    onToggleIdle={toggleIdle}
    onChoice={onChoice}
    onCardMenu={onCardMenu}
    onBeginRename={onBeginRename ? onBeginRenameById : undefined}
    onRenameGroup={onRenameTerminalGroup ? onRenameGroup : undefined}
    terminalSlot={<div ref={dialogHostRef} className="orbit-dialog-pane-host" />}
    rename={rename}
  />;
  return { openId, view };
}
