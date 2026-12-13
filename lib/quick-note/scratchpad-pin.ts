/** Session pin for the scratchpad. A refresh clears it. Escape and outside clicks do not. */

const listeners = new Set<() => void>();
let pinned = false;

function emit(): void {
  for (const listener of listeners) listener();
}

export function subscribeScratchpadPin(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function isScratchpadPinned(): boolean {
  return pinned;
}

export function toggleScratchpadPin(): void {
  pinned = !pinned;
  emit();
}
