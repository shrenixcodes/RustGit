import { listen, type Event, type Options, type UnlistenFn } from "@tauri-apps/api/event";

/**
 * Subscribes to a Tauri event with disposal-safe async unlisten handling.
 * Returns a synchronous cleanup function that cancels the listener even if
 * `listen()` resolves after cleanup has already run.
 */
export function listenTauriEvent<T>(
  eventName: string,
  handler: (event: Event<T>) => void,
  options?: Options,
): () => void {
  let disposed = false;
  let stop: UnlistenFn | null = null;
  const registration = options === undefined ? listen<T>(eventName, handler) : listen<T>(eventName, handler, options);
  void registration
    .then((unlisten: UnlistenFn) => {
      if (disposed) unlisten();
      else stop = unlisten;
    })
    .catch(() => {
      // Events are unavailable outside Tauri (tests or a plain browser).
    });
  return () => {
    disposed = true;
    stop?.();
  };
}

/** Explicit no-op handler for fire-and-forget async actions whose failures surface via stores/notices. */
export const ignoreRejection = (): void => {};
