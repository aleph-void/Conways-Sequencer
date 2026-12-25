import { defineStore } from 'pinia'
import { computed, ref, watch } from 'vue'
import { compileSong, windowEvents } from '../core/compile'
import {
  CONTINUE,
  GLOBAL_RESET_PULSE_MS,
  MIDI_BEATS_PER_QUARTER,
  START,
  STOP,
  isRealTime,
  noteOff,
  noteOn,
  songPositionPointer,
} from '../core/midi'
import { Scheduler } from '../core/scheduler'
import { clamp, type LoopRange } from '../core/song'
import {
  locate,
  quarterNotesAt,
  remapSeconds,
  sameTiming,
  secondsAtQuarterNotes,
  stepStartTime,
  type Position,
  type SectionTiming,
} from '../core/timing'
import { createWorkerTimers } from '../core/workerTimer'
import { useMidiStore } from './midi'
import { useSongStore } from './song'

function sameRange(a: LoopRange | null, b: LoopRange | null): boolean {
  return a === b || (a !== null && b !== null && a.start === b.start && a.end === b.end)
}

/**
 * Transport states:
 *  - stopped: nothing runs and the cursor sits at the start.
 *  - playing: the scheduler runs and the play gate is high.
 *  - paused: nothing runs, the gate is low, but the cursor keeps its position so playback
 *    can resume from there.
 *
 * "The start" is the start of the song, or of the loop range when the song has loop points:
 * playback then stays between them (the scheduler is fed just that window of the song) and
 * the Loop setting decides whether it repeats or stops at the end of the range.
 *
 * Gear on the sync output (see the midi store) follows along: MIDI clock ticks are compiled
 * into the scheduler's event list while a sync output is selected, Start or Song Position
 * Pointer + Continue go out whenever a pass begins (play, resume, reset, seek, loop points that
 * moved), and Stop whenever playback halts. Positions are those of the whole song, so a DAW
 * lands on the same bar as the cursor even when only the loop range plays.
 *
 * Messages already handed to an output cannot be taken back, and the scheduler hands them over
 * a little ahead of time. So pausing and stopping take effect where those end (a fraction of a
 * second on): the play gate drops and Stop goes out there, and the cursor rests there, so the
 * outputs, the sync and the cursor agree and resuming neither repeats nor skips anything.
 */
export const useTransportStore = defineStore('transport', () => {
  const songStore = useSongStore()
  const midi = useMidiStore()

  /** Seconds from song start of the start of what plays: the loop range, or the whole song. */
  const loopStart = computed(() => songStore.loopSeconds?.start ?? 0)

  const playing = ref(false)
  const paused = ref(false)
  /** Cursor, in seconds from the start of the song (not of the loop range). */
  const positionSeconds = ref(loopStart.value)
  const position = computed<Position | null>(() => locate(songStore.timeline, positionSeconds.value))
  /** Global step under the cursor while playing or paused, or -1 when stopped. */
  const currentStep = computed(() =>
    playing.value || paused.value ? (position.value?.globalStep ?? -1) : -1,
  )

  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now())

  /**
   * The play gate: the song's `playGateNote` is held on for the whole time the song is playing.
   * The pending note-off is remembered so the gate is released on the channel and note it was
   * raised on, even if the settings change mid-song.
   */
  let gateOff: number[] | null = null

  function raiseGate() {
    if (gateOff) return
    const { midiChannel, velocity, playGateNote } = songStore.song.settings
    gateOff = noteOff(midiChannel, playGateNote)
    midi.send(noteOn(midiChannel, playGateNote, velocity), now())
  }

  function releaseGate(at = now()) {
    if (!gateOff) return
    midi.send(gateOff, at)
    gateOff = null
  }

  /**
   * The global reset: one pulse on the song's `globalResetNote`, if it has one, telling other
   * gear to go back to its start. `at` is where the stop takes effect, after the gates drop.
   */
  function pulseReset(at: number) {
    const { midiChannel, velocity, globalResetNote } = songStore.song.settings
    if (globalResetNote === null) return
    midi.send(noteOn(midiChannel, globalResetNote, velocity), at)
    midi.send(noteOff(midiChannel, globalResetNote), at + GLOBAL_RESET_PULSE_MS)
  }

  // The scheduler's wake-ups run off a worker, so playback keeps time in a background tab.
  const timers = createWorkerTimers()

  const scheduler = new Scheduler({
    // Gates and the x16 clock go to the module; MIDI clock ticks go to the sync output.
    send: (data, at) => (isRealTime(data) ? midi.sendSync(data, at) : midi.send(data, at)),
    now,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    // The scheduler stops by itself when a non-looping song (or loop range) reaches its end.
    onStop: () => stop(),
  })

  let frame: unknown = null
  const raf: (cb: () => void) => unknown =
    typeof requestAnimationFrame === 'function' ? (cb) => requestAnimationFrame(cb) : (cb) => setTimeout(cb, 16)
  const caf: (h: unknown) => void =
    typeof cancelAnimationFrame === 'function'
      ? (h) => cancelAnimationFrame(h as number)
      : (h) => clearTimeout(h as ReturnType<typeof setTimeout>)

  /** What the scheduler holds: the window of the song it plays, in seconds from song start. */
  let loadedStart = 0
  let loadedDuration = 0
  let loadedRange: LoopRange | null = null
  let loadedTimeline: SectionTiming[] = []
  /** When the last Continue handed to the sync output takes effect (ms); it may still be to come. */
  let continueAt = Number.NEGATIVE_INFINITY

  function pump() {
    if (!scheduler.isRunning) return
    positionSeconds.value = loadedStart + scheduler.position()
    frame = raf(pump)
  }

  function stopFrames() {
    if (frame !== null) caf(frame)
    frame = null
  }

  /**
   * Tell the sync output where playback is about to go: Start when it is the top of the song,
   * otherwise Song Position Pointer then Continue, so a DAW picks up at the same bar.
   *
   * The pass begins `songSeconds` into the song at `passAt`; the messages go out at `syncAt`
   * (the same moment, unless an earlier Continue is still on its way). Song Position Pointer
   * counts whole sixteenth notes, and a receiver takes the first clock tick after Continue to be
   * that position. So from a point between two sixteenths (a pause can land anywhere) the
   * pointer names the next one and Continue is held back until just before the tick that falls
   * on it: the receiver sits out the ticks in between and comes in exactly in place.
   */
  function syncStart(songSeconds: number, passAt: number, syncAt: number) {
    const from = songSeconds + (syncAt - passAt) / 1000
    if (from <= 0) {
      midi.sendSync([START], syncAt)
      continueAt = Number.NEGATIVE_INFINITY
      return
    }
    const timeline = songStore.timeline
    const beats = quarterNotesAt(timeline, from) * MIDI_BEATS_PER_QUARTER
    let pointer = Math.round(beats)
    let at = syncAt
    if (Math.abs(beats - pointer) > 1e-6) {
      const boundary = secondsAtQuarterNotes(timeline, Math.ceil(beats) / MIDI_BEATS_PER_QUARTER)
      // Only when playback gets there in one go: not past the end of what plays.
      if (boundary !== null && boundary <= loadedStart + loadedDuration + 1e-9) {
        pointer = Math.ceil(beats)
        // A millisecond ahead of the tick, so the two cannot change places on the way out.
        at = Math.max(syncAt, passAt + (boundary - songSeconds) * 1000 - 1)
      }
    }
    midi.sendSync(songPositionPointer(pointer / MIDI_BEATS_PER_QUARTER), syncAt)
    midi.sendSync([CONTINUE], at)
    continueAt = at
  }

  /** When a sync message can go out: `at`, or right after a Continue that is still on its way. */
  function afterContinue(at: number): number {
    return Math.max(at, continueAt + 1)
  }

  /**
   * Begin a pass `offset` seconds into what plays, telling the sync output first. Everything is
   * stamped after the events already queued at the outputs, so a receiver counting clock ticks
   * from the Start or Continue counts exactly the ticks of the new pass; a pass that restarts a
   * running one is a Stop followed by a fresh start, as far as the receiver can tell.
   */
  function start(offset: number) {
    const at = scheduler.queuedUntil()
    const syncAt = afterContinue(at)
    if (scheduler.isRunning) midi.sendSync([STOP], syncAt)
    syncStart(loadedStart + offset, at, syncAt)
    scheduler.start(offset)
  }

  /**
   * Hand the song, or the window of it between the loop points, to the scheduler. While
   * playing, an edit is picked up seamlessly, and one that changes the timing (a tempo, a
   * section's length) carries on from the same place in the music rather than the same number
   * of seconds in, so the cursor stays on its beat and gear counting the clocks stays in step.
   * Loop points that moved restart playback inside the new range instead, carrying on from the
   * same place when the cursor is still inside it.
   */
  function reload() {
    const compiled = compileSong(songStore.song, { syncClock: midi.isSyncConnected })
    const range = songStore.loopSeconds
    const nextRange = songStore.song.settings.loopRange
    const moved = playing.value && !sameRange(loadedRange, nextRange)
    const was = moved ? loadedStart + scheduler.queuedPosition() : 0
    const oldStart = loadedStart
    const oldDuration = loadedDuration
    const oldTimeline = loadedTimeline
    loadedStart = range?.start ?? 0
    loadedDuration = range ? range.end - range.start : compiled.duration
    loadedRange = nextRange ? { ...nextRange } : null
    loadedTimeline = compiled.timeline
    const events = range ? windowEvents(compiled.events, range.start, range.end) : compiled.events
    const retimed =
      playing.value &&
      !moved &&
      !(oldStart === loadedStart && oldDuration === loadedDuration && sameTiming(oldTimeline, loadedTimeline))
    const remap = retimed
      ? (seconds: number) => remapSeconds(oldTimeline, loadedTimeline, oldStart + seconds) - loadedStart
      : undefined
    scheduler.load(events, loadedDuration, songStore.song.settings.loop, remap)
    if (moved && scheduler.isRunning) {
      const from = was - loadedStart
      start(from > 0 && from < loadedDuration ? from : 0)
      positionSeconds.value = loadedStart + scheduler.position()
    }
  }

  /** Stop the scheduler, the gate and the sync, leaving the cursor at `at` (stopped at the start, paused past it). */
  function halt(at: number) {
    const wasPlaying = playing.value
    // Where the events already handed to the outputs end: the gate and the sync stop there too.
    const when = scheduler.queuedUntil()
    scheduler.stop(false)
    releaseGate(when)
    if (wasPlaying) midi.sendSync([STOP], afterContinue(when))
    stopFrames()
    playing.value = false
    positionSeconds.value = at
    paused.value = at > loopStart.value
  }

  /** Start playing from `fromSeconds`: the paused position by default, the start when stopped. */
  function play(fromSeconds = positionSeconds.value) {
    if (songStore.duration <= 0) return
    reload()
    // A cursor outside what plays (the song shrank or the loop points moved while paused) starts over.
    const offset = fromSeconds - loadedStart
    const from = offset > 0 && offset < loadedDuration ? offset : 0
    // The gate goes high before the first step so the module sees "playing" first.
    raiseGate()
    start(from)
    playing.value = scheduler.isRunning
    if (playing.value) {
      paused.value = false
      positionSeconds.value = loadedStart + from
      stopFrames()
      pump()
    } else {
      releaseGate()
      midi.sendSync([STOP], afterContinue(now()))
    }
  }

  /**
   * Stop where playback gets to once the events already handed to the outputs have played, so
   * `resume()` carries on from exactly there.
   */
  function pause() {
    if (!playing.value) return
    halt(loadedStart + scheduler.queuedPosition())
  }

  /** Continue from the paused position (or start from the top when stopped). */
  function resume() {
    if (playing.value) return
    play()
  }

  /** Return the cursor to the start. Playback, if running, restarts from there and keeps going. */
  function reset() {
    if (playing.value) {
      start(0)
      positionSeconds.value = loadedStart
      return
    }
    positionSeconds.value = loopStart.value
    paused.value = false
  }

  /**
   * Put the cursor at `seconds` from song start. Stopped or paused, it just moves there (and
   * sits "paused", so it shows, unless that is the start). Playing, playback jumps there and
   * carries on; a target outside the loop points, which playback cannot reach, pauses there.
   */
  function seek(seconds: number) {
    const at = clamp(seconds, 0, songStore.duration)
    if (playing.value) {
      const offset = at - loadedStart
      if (offset >= 0 && offset < loadedDuration) {
        start(offset)
        positionSeconds.value = at
      } else {
        halt(at)
      }
      return
    }
    positionSeconds.value = at
    paused.value = at > loopStart.value
  }

  /** Put the cursor at the start of a step on the whole-song step axis. */
  function seekToStep(globalStep: number) {
    seek(stepStartTime(songStore.timeline, globalStep))
  }

  /**
   * Stop and return the cursor to the start, then pulse the global reset. A pause does not
   * reset, as it resumes mid-song; stopping from the pause does. Already stopped, nothing is sent.
   */
  function stop() {
    const wasActive = playing.value || paused.value
    const at = scheduler.queuedUntil()
    halt(loopStart.value)
    if (wasActive) pulseReset(at)
  }

  /** Play/pause, the Space key behaviour. */
  function toggle() {
    if (playing.value) pause()
    else play()
  }

  /** Stop everything: the song, every output on the module and whatever follows the sync output. */
  function panic() {
    const wasPlaying = playing.value
    const wasActive = wasPlaying || paused.value
    const at = scheduler.queuedUntil()
    halt(loopStart.value)
    // Stopping already told the sync output while playing; stopped, Esc still halts gear that runs on.
    if (!wasPlaying) midi.sendSync([STOP], now())
    const { midiChannel, baseNote, playGateNote, measureTriggerNote, globalResetNote } = songStore.song.settings
    midi.panic(midiChannel, baseNote, playGateNote, measureTriggerNote, globalResetNote)
    // After the flood, whose note-offs would cut the pulse short.
    if (wasActive) pulseReset(at)
  }

  // Live-edit: recompile while playing so grid edits are heard on the next pass.
  watch(
    () => songStore.revision,
    () => {
      if (playing.value) reload()
    },
  )

  watch(
    () => songStore.song.settings.loop,
    (loop) => scheduler.setLoop(loop),
  )

  // A sync output chosen while playing gets the clock from here on, and is told where the song
  // is: the pass restarts in place so its ticks and its Continue line up. One deselected or
  // unplugged just stops being fed.
  watch(
    () => (midi.isSyncConnected ? midi.syncOutputId : null),
    (id) => {
      if (!playing.value) return
      reload()
      if (id) start(scheduler.queuedPosition())
    },
  )

  // A stopped cursor sits at the start of what plays, so it follows the loop points.
  watch(loopStart, (at) => {
    if (!playing.value && !paused.value) positionSeconds.value = at
  })

  return {
    playing,
    paused,
    positionSeconds,
    position,
    currentStep,
    play,
    pause,
    resume,
    reset,
    seek,
    seekToStep,
    stop,
    toggle,
    panic,
  }
})
