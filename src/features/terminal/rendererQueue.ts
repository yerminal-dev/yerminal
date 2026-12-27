const STEP_MS = 120;
/** Rest needed after a move before the queue goes on, so a user who keeps moving is never interrupted. */
const SETTLE_MS = 300;

export type RendererQueue = {
  /** Runs `task` when its turn comes. Returns a function that takes it out of the queue. */
  add(task: () => void): () => void;
  /** While the view moves nothing is started; the queue goes on once it stands still. */
  setPaused(paused: boolean): void;
};

/** Starts GPU renderers one at a time: creating one stalls the page, so several at once would freeze it visibly. */
export function createRendererQueue(stepMs = STEP_MS, settleMs = SETTLE_MS): RendererQueue {
  const tasks: Array<() => void> = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  let paused = false;
  const schedule = (delay = stepMs) => {
    if (timer !== null || paused || tasks.length === 0) return;
    timer = setTimeout(() => {
      timer = null;
      tasks.shift()?.();
      schedule();
    }, delay);
  };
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
      schedule(settleMs);
    },
  };
}

export const rendererQueue = createRendererQueue();
