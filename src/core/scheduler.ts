import type { MidiEvent } from './compile'
import { noteOffFor } from './midi'

export interface SchedulerDeps {
  /** Send a MIDI message at an absolute timestamp (ms, same clock as `now`). */
  send: (data: number[], timestampMs: number) => void
  /** Monotonic clock in ms (performance.now in the browser). */
  now: () => number
  setTimeout: (fn: () => void, ms: number) => unknown
  clearTimeout: (handle: unknown) => void
  /** How far ahead (ms) events are handed to the MIDI output. */
  lookaheadMs?: number
  /** How often (ms) the scheduler wakes up to fill the look-ahead window. */
  intervalMs?: number
  onStop?: () => void
}

/**
 * Look-ahead scheduler. Events are handed to the MIDI output slightly ahead of
 * time with precise timestamps, so JS timer jitter never reaches the module.
 * The scheduler owns no DOM or Vue state, so it is fully testable with fake timers.
 *
 * It knows nothing about ports: `send` gets every event, gates and sync clock ticks alike,
 * and the transport routes them. Only note-on and note-off events are tracked as sounding.
 */
export class Scheduler {
  private events: MidiEvent[] = []
  private duration = 0
  private loop = false
  private index = 0
  private loopCount = 0
  private startMs = 0
  private timer: unknown = null
  private running = false
  private sounding = new Map<number, number[]>()
  /** Absolute timestamp (ms) of the last event handed to the output. */
  private lastSentAt = Number.NEGATIVE_INFINITY
  /**
   * The same event in song terms: its own `time` and the pass of the loop it was sent in. Kept
   * as sent, because working them back out of `lastSentAt` loses the last bits of the float and
   * can land just before the event, which would send it twice.
   */
  private lastSentTime = 0
  private lastSentLoop = 0
  private readonly lookaheadMs: number
  private readonly intervalMs: number

  constructor(private readonly deps: SchedulerDeps) {
    this.lookaheadMs = deps.lookaheadMs ?? 120
    this.intervalMs = deps.intervalMs ?? 25
  }

  /**
   * Swap in new material. While running, playback continues seamlessly: events
   * that were already handed to the output are not re-sent, and the new list is
   * resumed right after the last event that went out.
   *
   * Material whose timing changed (another tempo, a longer section) needs `remap`: given a
   * position in seconds in the old material, it returns where that point of the music lies in
   * the new one. Playback then carries on from the same place in the music, joined where the
   * events already queued at the output end, so a clock that runs through both stays even.
   * Without it, a change of duration keeps the position in seconds.
   */
  load(events: MidiEvent[], duration: number, loop: boolean, remap?: (seconds: number) => number): void {
    if (!this.running) {
      this.events = events
      this.duration = duration
      this.loop = loop
      return
    }
    if (duration <= 0) {
      this.stop()
      this.events = events
      this.duration = duration
      this.loop = loop
      return
    }
    const now = this.deps.now()
    // Where the old material stops and the new one takes over: right after the last event
    // handed to the output when that is still to come (it cannot be taken back), else now.
    const queued = this.lastSentAt >= now
    const joinMs = queued ? this.lastSentAt : now
    let pass = this.lastSentLoop
    let time = this.lastSentTime
    if (!queued) {
      const elapsed = Math.max(0, (now - this.startMs) / 1000)
      pass = this.loop ? Math.floor(elapsed / this.duration) : 0
      time = Math.min(elapsed - pass * this.duration, this.duration)
    }
    if (remap || duration !== this.duration) {
      // The timing changed: re-anchor so the join falls on the same place in the new material.
      time = remap ? remap(time) : time
      time = loop && time >= duration ? time % duration : Math.max(0, Math.min(time, duration))
      pass = 0
      this.startMs = joinMs - time * 1000
      // A remapped time is a hair off the event it stands for; do not send that one again.
      if (queued) time += REMAP_TOLERANCE_SECONDS
    }
    this.events = events
    this.duration = duration
    this.loop = loop
    this.loopCount = pass
    // An event sent at the join is behind us; one that falls exactly on "now" is still to go.
    this.index = queued ? firstEventAfter(events, time) : firstEventFrom(events, time)
    if (queued) {
      this.lastSentLoop = pass
      this.lastSentTime = time
    }

    // A note that is sounding keeps ringing only if the new material still ends it.
    for (const [note, off] of [...this.sounding]) {
      const next = this.nextEventForNote(note, this.index) ?? (this.loop ? this.nextEventForNote(note, 0) : undefined)
      if (!next || next.kind !== 'off') {
        this.deps.send(off, Math.max(now, this.lastSentAt))
        this.sounding.delete(note)
      }
    }
  }

  /** The first event for `note` at or after index `from`, in play order. */
  private nextEventForNote(note: number, from: number): MidiEvent | undefined {
    for (let i = from; i < this.events.length; i++) {
      const event = this.events[i]!
      if (event.note === note) return event
    }
    return undefined
  }

  setLoop(loop: boolean): void {
    this.loop = loop
  }

  get isRunning(): boolean {
    return this.running
  }

  /** Current playback position in seconds, wrapped into [0, duration) when looping. */
  position(): number {
    if (!this.running || this.duration <= 0) return 0
    const elapsed = Math.max(0, (this.deps.now() - this.startMs) / 1000)
    if (this.loop) return elapsed % this.duration
    return Math.min(elapsed, this.duration)
  }

  /**
   * When the next message can go out: now, or after the last event already handed to the output
   * while running, since queued events cannot be taken back. A new pass starts here (see
   * `start`), and so should anything the transport sends alongside it, such as sync messages.
   */
  queuedUntil(): number {
    const now = this.deps.now()
    return this.running ? Math.max(now, this.lastSentAt) : now
  }

  /**
   * The playback position at `queuedUntil()`: where the output will have got to once everything
   * already handed to it has played. Stopping takes effect there, so this is where a pause
   * really lands, and resuming from it neither repeats nor skips anything.
   */
  queuedPosition(): number {
    if (!this.running || this.duration <= 0) return 0
    const elapsed = Math.max(0, (this.queuedUntil() - this.startMs) / 1000)
    if (this.loop) return elapsed % this.duration
    return Math.min(elapsed, this.duration)
  }

  start(fromSeconds = 0): void {
    // Events already handed to the output stay queued, so the new pass begins after them.
    const anchor = this.queuedUntil()
    if (this.running) this.stop(false)
    if (this.duration <= 0) return
    const from = Math.max(0, Math.min(fromSeconds, this.duration))
    this.running = true
    this.loopCount = 0
    this.startMs = anchor - from * 1000
    this.lastSentAt = Number.NEGATIVE_INFINITY
    this.index = firstEventFrom(this.events, from)
    this.raiseSpanningGates(from)
    this.tick()
  }

  /**
   * When starting mid-song (resuming from a pause, say), a gate whose note-on lies before
   * `from` and whose note-off lies after it is still meant to be high, so its note-on is
   * re-sent at the start position. Only events of the current pass are considered.
   */
  private raiseSpanningGates(from: number): void {
    const open = new Map<number, MidiEvent>()
    for (let i = 0; i < this.index; i++) {
      const event = this.events[i]!
      if (event.kind === 'on') open.set(event.note, event)
      else if (event.kind === 'off') open.delete(event.note)
    }
    if (open.size === 0) return
    const at = this.startMs + from * 1000
    for (const event of open.values()) {
      this.deps.send(event.data, at)
      this.sounding.set(event.note, noteOffFor(event.data))
    }
    this.lastSentAt = at
    this.lastSentTime = from
    this.lastSentLoop = 0
  }

  stop(notify = true): void {
    if (!this.running) return
    this.running = false
    if (this.timer !== null) {
      this.deps.clearTimeout(this.timer)
      this.timer = null
    }
    // Note-offs go out after the last event already handed to the output, so a note-on that is
    // still queued inside the look-ahead window cannot outlive its note-off and stick high.
    const at = Math.max(this.deps.now(), this.lastSentAt)
    for (const data of this.sounding.values()) this.deps.send(data, at)
    this.sounding.clear()
    if (notify) this.deps.onStop?.()
  }

  private tick = (): void => {
    if (!this.running) return
    const now = this.deps.now()
    const horizon = now + this.lookaheadMs

    for (;;) {
      if (this.index >= this.events.length) {
        if (this.loop && this.events.length > 0) {
          this.loopCount += 1
          this.index = 0
          continue
        }
        break
      }
      const event = this.events[this.index]!
      const at = this.startMs + (event.time + this.loopCount * this.duration) * 1000
      if (at > horizon) break
      this.deps.send(event.data, at)
      this.lastSentAt = at
      this.lastSentTime = event.time
      this.lastSentLoop = this.loopCount
      if (event.kind === 'on') this.sounding.set(event.note, noteOffFor(event.data))
      else if (event.kind === 'off') this.sounding.delete(event.note)
      this.index += 1
    }

    if (!this.loop) {
      const endMs = this.startMs + this.duration * 1000
      if (this.index >= this.events.length && now >= endMs) {
        this.stop()
        return
      }
    }
    this.timer = this.deps.setTimeout(this.tick, this.intervalMs)
  }
}

/**
 * How far past a remapped join an event must lie to count as not sent yet. Far below the gap
 * between any two events that could follow each other on one note or clock (2 ms at the least).
 */
const REMAP_TOLERANCE_SECONDS = 1e-6

/** Index of the first event at or after `time` in a time-sorted list (its length when there is none). */
function firstEventFrom(events: readonly MidiEvent[], time: number): number {
  return lowerBound(events, (e) => e.time >= time)
}

/** Index of the first event strictly after `time` in a time-sorted list (its length when there is none). */
function firstEventAfter(events: readonly MidiEvent[], time: number): number {
  return lowerBound(events, (e) => e.time > time)
}

/** Binary search: the first index whose event satisfies `test`, which must be false then true along the list. */
function lowerBound(events: readonly MidiEvent[], test: (e: MidiEvent) => boolean): number {
  let lo = 0
  let hi = events.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (test(events[mid]!)) hi = mid
    else lo = mid + 1
  }
  return lo
}
