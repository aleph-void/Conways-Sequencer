import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createWorkerTimers } from './workerTimer'

/** A stand-in for the timer worker: it records what it is asked and fires on demand. */
function fakeWorker() {
  const asked: Array<{ id: number; ms?: number }> = []
  const worker = {
    asked,
    onmessage: null as ((event: { data: unknown }) => void) | null,
    onerror: null as ((event: unknown) => void) | null,
    postMessage: (message: unknown) => void asked.push(message as { id: number; ms?: number }),
    fire: (id: number) => worker.onmessage?.({ data: id }),
  }
  return worker
}

describe('createWorkerTimers', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('waits in the worker and runs the callback when the worker says it is due', () => {
    const worker = fakeWorker()
    const timers = createWorkerTimers(() => worker)
    const fn = vi.fn<() => void>()
    timers.setTimeout(fn, 25)
    expect(worker.asked).toEqual([{ id: 1, ms: 25 }])
    // The page's own timers play no part: a throttled background tab cannot hold it up.
    vi.advanceTimersByTime(1000)
    expect(fn).not.toHaveBeenCalled()
    worker.fire(1)
    expect(fn).toHaveBeenCalledTimes(1)
    worker.fire(1)
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it('starts the worker only once, with the first timer', () => {
    const create = vi.fn(() => fakeWorker())
    const timers = createWorkerTimers(create)
    expect(create).not.toHaveBeenCalled()
    timers.setTimeout(() => {}, 1)
    timers.setTimeout(() => {}, 1)
    expect(create).toHaveBeenCalledTimes(1)
  })

  it('cancels a timer in the worker and ignores it if it fires anyway', () => {
    const worker = fakeWorker()
    const timers = createWorkerTimers(() => worker)
    const fn = vi.fn<() => void>()
    const handle = timers.setTimeout(fn, 25)
    timers.clearTimeout(handle)
    expect(worker.asked).toEqual([{ id: 1, ms: 25 }, { id: 1 }])
    worker.fire(1)
    expect(fn).not.toHaveBeenCalled()
  })

  it("uses the page's timers where no worker can be started", () => {
    const timers = createWorkerTimers(() => null)
    const fn = vi.fn<() => void>()
    const cancelled = vi.fn<() => void>()
    timers.setTimeout(fn, 25)
    timers.clearTimeout(timers.setTimeout(cancelled, 25))
    vi.advanceTimersByTime(25)
    expect(fn).toHaveBeenCalledTimes(1)
    expect(cancelled).not.toHaveBeenCalled()
  })

  it("moves waiting timers to the page when the worker fails, and stays there", () => {
    const worker = fakeWorker()
    const timers = createWorkerTimers(() => worker)
    const first = vi.fn<() => void>()
    const second = vi.fn<() => void>()
    timers.setTimeout(first, 100)
    const handle = timers.setTimeout(second, 100)
    vi.advanceTimersByTime(40)
    worker.onerror?.(new Error('gone'))
    timers.clearTimeout(handle)
    vi.advanceTimersByTime(59)
    expect(first).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).not.toHaveBeenCalled()
    // From here on the page's timers are used directly.
    const later = vi.fn<() => void>()
    timers.setTimeout(later, 10)
    expect(worker.asked).toHaveLength(2)
    vi.advanceTimersByTime(10)
    expect(later).toHaveBeenCalledTimes(1)
  })

  it('falls back when the worker cannot be reached', () => {
    const worker = fakeWorker()
    worker.postMessage = () => {
      throw new Error('terminated')
    }
    const timers = createWorkerTimers(() => worker)
    const fn = vi.fn<() => void>()
    timers.setTimeout(fn, 20)
    vi.advanceTimersByTime(20)
    expect(fn).toHaveBeenCalledTimes(1)
  })
})
