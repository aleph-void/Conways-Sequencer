/**
 * Timers that keep time while the page is in the background.
 *
 * Browsers slow a hidden tab's own timers down to about one a second (and further after a
 * while), far too coarse for the scheduler, which must wake every few tens of milliseconds to
 * keep the MIDI output fed. A worker's timers are not slowed the same way, so the waiting is
 * done there and the page is only told when a timer is due. Where workers are not available
 * (tests, very locked-down pages), the page's own timers are used instead.
 */
export interface Timers {
  setTimeout: (fn: () => void, ms: number) => unknown
  clearTimeout: (handle: unknown) => void
}

/** What runs inside the worker: plain timers, reported back by id. */
const WORKER_SOURCE = `
const timers = new Map()
self.onmessage = (event) => {
  const { id, ms } = event.data
  if (ms === undefined) {
    clearTimeout(timers.get(id))
    timers.delete(id)
    return
  }
  timers.set(id, setTimeout(() => {
    timers.delete(id)
    self.postMessage(id)
  }, ms))
}
`

interface WorkerLike {
  postMessage: (message: unknown) => void
  onmessage: ((event: { data: unknown }) => void) | null
  onerror: ((event: unknown) => void) | null
}

const pageTimers: Timers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
}

/** Start the timer worker, or return null where that is not possible. */
function startWorker(): WorkerLike | null {
  try {
    if (typeof Worker !== 'function' || typeof Blob !== 'function' || typeof URL?.createObjectURL !== 'function') return null
    const url = URL.createObjectURL(new Blob([WORKER_SOURCE], { type: 'text/javascript' }))
    return new Worker(url) as unknown as WorkerLike
  } catch {
    return null
  }
}

/**
 * Timers backed by a worker, falling back to the page's own. `create` is injectable for tests.
 * The worker is only started when the first timer is set. If it fails later on, timers still
 * waiting are moved to the page so nothing is left hanging.
 */
export function createWorkerTimers(create: () => WorkerLike | null = startWorker): Timers {
  let worker: WorkerLike | null | undefined
  let nextId = 1
  /** Timers waiting in the worker: id -> what to run and when it is due (ms, Date.now). */
  const waiting = new Map<number, { fn: () => void; due: number }>()
  /** Timers that had to be moved to the page after the worker failed: id -> page handle. */
  const moved = new Map<number, unknown>()

  function fail() {
    worker = null
    for (const [id, { fn, due }] of waiting) {
      moved.set(
        id,
        pageTimers.setTimeout(() => {
          moved.delete(id)
          fn()
        }, Math.max(0, due - Date.now())),
      )
    }
    waiting.clear()
  }

  function ensure(): WorkerLike | null {
    if (worker !== undefined) return worker
    worker = create()
    if (worker) {
      worker.onmessage = (event) => {
        const id = event.data as number
        const timer = waiting.get(id)
        if (!timer) return
        waiting.delete(id)
        timer.fn()
      }
      worker.onerror = fail
    }
    return worker
  }

  return {
    setTimeout(fn, ms) {
      const w = ensure()
      if (!w) return pageTimers.setTimeout(fn, ms)
      const id = nextId++
      waiting.set(id, { fn, due: Date.now() + ms })
      try {
        w.postMessage({ id, ms })
      } catch {
        fail()
      }
      return { workerTimer: id }
    },
    clearTimeout(handle) {
      const id = (handle as { workerTimer?: number } | null)?.workerTimer
      if (id === undefined) {
        pageTimers.clearTimeout(handle)
        return
      }
      if (waiting.delete(id)) {
        try {
          worker?.postMessage({ id })
        } catch {
          // The worker is gone; there is nothing left to cancel.
        }
      } else if (moved.has(id)) {
        pageTimers.clearTimeout(moved.get(id))
        moved.delete(id)
      }
    },
  }
}
