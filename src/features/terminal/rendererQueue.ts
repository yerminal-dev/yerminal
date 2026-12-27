const STEP_MS = 120;
/** Rest needed after a move or an input before the next start, so a user who is busy is never interrupted. */
const QUIET_MS = 500;

export type RendererQueue = {
  /** Runs `task` when its turn comes. Returns a function that takes it out of the queue. */
  add(task: () => void): () => void;
  /** While the view moves nothing is started; the queue goes on once it has stood still for a while. */
  setPaused(paused: boolean): void;
  /** The user typed, pointed or scrolled: the next start waits for a quiet moment. */
  noteInput(): void;
};

/** Starts GPU renderers one at a time in quiet moments: creating one stalls the page for a visible moment. */
export function createRendererQueue(stepMs = STEP_MS, quietMs = QUIET_MS): RendererQueue {
  const tasks: Array<() => void> = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  let paused = false;
  let busyUntil = 0;
  const schedule = () => {
    if (timer !== null || paused || tasks.length === 0) return;
    timer = setTimeout(() => {
      timer = null;
      if (Date.now() >= busyUntil) tasks.shift()?.();
      schedule();
    }, Math.max(stepMs, busyUntil - Date.now()));
  };
  const noteInput = () => { busyUntil = Date.now() + quietMs; };
  return {
    add(task) {
      tasks.push(task);
      schedule();
      return () => {
        const index = tasks.indexOf(task);
        if (index >= 0) tasks.splice(index, 1);
      };
    },
    setPaused(next) {
      if (paused === next) return;
      paused = next;
      if (timer !== null) clearTimeout(timer);
      timer = null;
      noteInput();
      schedule();
    },
    noteInput,
  };
}

export const rendererQueue = createRendererQueue();

if (typeof window !== "undefined") {
  for (const type of ["keydown", "pointerdown", "pointermove", "wheel"]) {
    window.addEventListener(type, rendererQueue.noteInput, { capture: true, passive: true });
  }
}
