type Flusher = () => Promise<void>;

let currentFlusher: Flusher | null = null;

/** Registers the active ActivityChartScreen's pending-date flusher while mounted. */
export function registerActivityDateFlusher(flusher: Flusher): () => void {
  currentFlusher = flusher;
  return () => {
    if (currentFlusher === flusher) {
      currentFlusher = null;
    }
  };
}

/** Flushes any unsaved activity chart date edits before switching pages. */
export async function flushPendingActivityDates(): Promise<void> {
  if (currentFlusher) {
    await currentFlusher();
  }
}
