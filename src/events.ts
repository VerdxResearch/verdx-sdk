/**
 * A one-file event emitter, so the SDK keeps zero runtime dependencies.
 *
 * The rule that matters here: a listener that throws is the listener's
 * problem, never the emitter's. A progress callback with a typo in it must not
 * abort a filing that already reached the cluster, and it must not reject the
 * promise the caller is awaiting for the ruling.
 */

export type Listener<E> = (event: E) => void

export interface Emitter<E> {
  /** Subscribe. Returns the unsubscribe function. */
  on(listener: Listener<E>): () => void
  emit(event: E): void
  clear(): void
}

/** Report a listener failure without letting it escape, and without assuming a console exists. */
function report(error: unknown): void {
  const console = globalThis.console
  if (console && typeof console.error === "function") {
    console.error("[verdx] an event listener threw; the error was contained here.", error)
  }
}

export function createEmitter<E>(): Emitter<E> {
  const listeners = new Set<Listener<E>>()

  return {
    on(listener: Listener<E>): () => void {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },

    emit(event: E): void {
      // Iterated over a copy: a listener is allowed to unsubscribe itself, or
      // any other listener, from inside the callback.
      for (const listener of [...listeners]) {
        try {
          listener(event)
        } catch (error) {
          report(error)
        }
      }
    },

    clear(): void {
      listeners.clear()
    },
  }
}
