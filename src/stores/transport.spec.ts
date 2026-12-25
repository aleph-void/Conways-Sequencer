import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { useMidiStore, type MidiAccessLike, type MidiOutputLike } from './midi'
import { useSongStore } from './song'
import { useTransportStore } from './transport'

function fakeOutput(): MidiOutputLike & { sent: Array<[number[], number | undefined]> } {
  const sent: Array<[number[], number | undefined]> = []
  return { id: 'o', name: 'o', manufacturer: '', state: 'connected', sent, send: (d, t) => sent.push([[...d], t]) }
}

describe('useTransportStore', () => {
  let out: ReturnType<typeof fakeOutput>

  beforeEach(async () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
    vi.spyOn(performance, 'now').mockImplementation(() => Date.now())
    localStorage.clear()
    setActivePinia(createPinia())
    out = fakeOutput()
    const access: MidiAccessLike = { outputs: new Map([['o', out]]), onstatechange: null }
    await useMidiStore().requestAccess(async () => access)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('plays the compiled song through the MIDI store and tracks position', async () => {
    const song = useSongStore()
    const transport = useTransportStore()
    const sec = song.song.sections[0]!
    const ch = song.song.channels[0]!.id
    song.toggleStep(sec.id, ch, 0)
    song.toggleStep(sec.id, ch, 4)

    transport.play()
    expect(transport.playing).toBe(true)
    // The play gate goes high first, then the first step's note-on.
    expect(out.sent[0]).toEqual([[0x90, 99, 100], 0])
    expect(out.sent[1]).toEqual([[0x90, 36, 100], 0])
    await vi.advanceTimersByTimeAsync(600)
    // Each gate holds for its whole 125 ms step, minus the 2 ms gap before the next step.
    expect(out.sent.filter((s) => s[0][1] === 36).map((s) => s[1])).toEqual([0, 123, 500, 623])
    expect(transport.positionSeconds).toBeCloseTo(0.6, 1)
    expect(transport.currentStep).toBe(4)
    expect(transport.position?.sectionIndex).toBe(0)

    transport.stop()
    expect(transport.playing).toBe(false)
    expect(transport.positionSeconds).toBe(0)
    expect(transport.currentStep).toBe(-1)
    // The gate drops where the events already handed to the output end (the clock pulse at
    // 718.75 ms, inside the 120 ms look-ahead), not while they are still playing out.
    expect(out.sent.at(-1)).toEqual([[0x80, 99, 0], 718.75])
    expect(Math.max(...out.sent.map((s) => s[1]!))).toBe(718.75)
  })

  it('pulses the x16 clock on note 98 sixteen times per quarter note while playing', async () => {
    const transport = useTransportStore()
    transport.play()
    await vi.advanceTimersByTimeAsync(1000)
    const ons = out.sent.filter((s) => s[0][0] === 0x90 && s[0][1] === 98).map((s) => s[1]!)
    const offs = out.sent.filter((s) => s[0][0] === 0x80 && s[0][1] === 98).map((s) => s[1]!)
    // 120 BPM: a beat is 500 ms, so a pulse every 31.25 ms, high for half of that.
    expect(ons.filter((t) => t < 500)).toHaveLength(16)
    expect(ons.slice(0, 3)).toEqual([0, 31.25, 62.5])
    expect(ons[16]).toBe(500)
    expect(offs.slice(0, 2)).toEqual([15.625, 46.875])
    expect(out.sent[0]).toEqual([[0x90, 99, 100], 0]) // the play gate still goes first
    transport.stop()
    // Nothing on the clock note is sent after stop, apart from releasing a pulse that was high.
    const after = out.sent.slice(out.sent.findIndex((s) => s[0][1] === 99 && s[0][0] === 0x80))
    expect(after.filter((s) => s[0][1] === 98 && s[0][0] === 0x90)).toHaveLength(0)
  })

  it('holds the play gate on note 99 while playing and releases it on stop', () => {
    const transport = useTransportStore()
    const gate = () => out.sent.filter((s) => s[0][1] === 99).map((s) => s[0])
    transport.play()
    expect(gate()).toEqual([[0x90, 99, 100]])
    transport.stop()
    expect(gate()).toEqual([[0x90, 99, 100], [0x80, 99, 0]])
    transport.stop() // a second stop does not release the gate twice
    expect(gate()).toHaveLength(2)
  })

  it('sends the play gate on the configured channel with the configured velocity', () => {
    const song = useSongStore()
    song.updateSettings({ midiChannel: 5, velocity: 64 })
    const transport = useTransportStore()
    transport.play()
    expect(out.sent[0]![0]).toEqual([0x94, 99, 64])
    // The gate is released on the channel it was raised on, even if the setting changed meanwhile.
    song.updateSettings({ midiChannel: 2 })
    transport.stop()
    expect(out.sent.at(-1)![0]).toEqual([0x84, 99, 0])
  })

  it('sends the play gate on the configured note and releases that same note', () => {
    const song = useSongStore()
    song.updateSettings({ playGateNote: 100 })
    const transport = useTransportStore()
    transport.play()
    expect(out.sent[0]![0]).toEqual([0x90, 100, 100])
    song.updateSettings({ playGateNote: 99 })
    transport.stop()
    expect(out.sent.at(-1)![0]).toEqual([0x80, 100, 0])
  })

  it('releases the play gate when a non-looping song reaches its end', async () => {
    const song = useSongStore()
    song.updateSettings({ loop: false })
    const transport = useTransportStore()
    transport.play()
    expect(out.sent.filter((s) => s[0][1] === 99)).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(8100)
    expect(transport.playing).toBe(false)
    expect(out.sent.filter((s) => s[0][1] === 99).map((s) => s[0])).toEqual([[0x90, 99, 100], [0x80, 99, 0]])
  })

  it('does not raise the play gate for a song that cannot play', () => {
    const song = useSongStore()
    song.removeSection(song.song.sections[0]!.id)
    const transport = useTransportStore()
    transport.play()
    expect(out.sent).toHaveLength(0)
  })

  it('toggle plays and pauses', async () => {
    const transport = useTransportStore()
    transport.toggle()
    expect(transport.playing).toBe(true)
    await vi.advanceTimersByTimeAsync(300)
    transport.toggle()
    expect(transport.playing).toBe(false)
    expect(transport.paused).toBe(true)
    // The pause lands where the events already handed to the output end, inside the look-ahead.
    expect(transport.positionSeconds).toBeGreaterThanOrEqual(0.3)
    expect(transport.positionSeconds).toBeLessThanOrEqual(0.42)
  })

  it('pauses where the queued events end, keeps the readout there and resumes from it', async () => {
    const song = useSongStore()
    const transport = useTransportStore()
    const sec = song.song.sections[0]!
    const ch = song.song.channels[0]!.id
    song.toggleStep(sec.id, ch, 0)
    song.toggleStep(sec.id, ch, 8) // 1.0 s in
    transport.play()
    await vi.advanceTimersByTimeAsync(600)

    transport.pause()
    expect(transport.playing).toBe(false)
    expect(transport.paused).toBe(true)
    // Events up to 720 ms were already handed to the output; the last is the clock pulse at
    // 718.75 ms, and that is where the pause takes effect: the cursor, and the gate dropping.
    expect(transport.positionSeconds).toBeCloseTo(0.71875, 6)
    expect(transport.currentStep).toBe(5)
    expect(transport.position?.sectionIndex).toBe(0)
    // Pausing drops the gate (after the note-off of any clock pulse that was high)...
    expect(out.sent.at(-1)).toEqual([[0x80, 99, 0], 718.75])
    expect(Math.max(...out.sent.map((s) => s[1]!))).toBe(718.75)
    const sentBefore = out.sent.length
    // ...and nothing more goes out while paused.
    await vi.advanceTimersByTimeAsync(1000)
    expect(out.sent).toHaveLength(sentBefore)
    expect(transport.positionSeconds).toBeCloseTo(0.71875, 6)

    transport.resume()
    expect(transport.playing).toBe(true)
    expect(transport.paused).toBe(false)
    // The gate goes high again; the step at 0 s is not replayed, and the one at 1.0 s follows
    // 281.25 ms later: nothing between the pause point and it is repeated or skipped.
    expect(out.sent[sentBefore]).toEqual([[0x90, 99, 100], 1600])
    await vi.advanceTimersByTimeAsync(500)
    const ons = out.sent.slice(sentBefore + 1).filter((s) => s[0][0] === 0x90 && s[0][1] === 36)
    expect(ons).toEqual([[[0x90, 36, 100], 1881.25]])
    // The clock carries on at its 31.25 ms spacing from the pulse the pause landed on.
    const clockOns = out.sent.slice(sentBefore + 1).filter((s) => s[0][0] === 0x90 && s[0][1] === 98).map((s) => s[1]!)
    expect(clockOns.slice(0, 3)).toEqual([1600, 1631.25, 1662.5])
    expect(transport.positionSeconds).toBeCloseTo(1.2, 1)
  })

  it('resumes a gate that was held across the pause point', async () => {
    const song = useSongStore()
    const transport = useTransportStore()
    const sec = song.song.sections[0]!
    const ch = song.song.channels[0]!.id
    for (const step of [0, 1, 2, 3, 4, 5, 6, 7]) song.toggleStep(sec.id, ch, step) // one gate for the whole bar
    transport.play()
    await vi.advanceTimersByTimeAsync(500)
    transport.pause()
    const gates = () => out.sent.filter((s) => s[0][1] === 36 || s[0][1] === 99)
    // The held gate is dropped on pause, then the play gate is released.
    expect(gates().slice(-2).map((s) => s[0])).toEqual([[0x80, 36, 0], [0x80, 99, 0]])
    transport.resume()
    // ...and raised again on resume, right after the play gate.
    expect(gates().slice(-2)).toEqual([[[0x90, 99, 100], 500], [[0x90, 36, 100], 500]])
  })

  it('reset returns the cursor to the start and keeps playing', async () => {
    const song = useSongStore()
    const transport = useTransportStore()
    const sec = song.song.sections[0]!
    const ch = song.song.channels[0]!.id
    song.toggleStep(sec.id, ch, 0)
    transport.play()
    await vi.advanceTimersByTimeAsync(700)
    expect(transport.currentStep).toBe(5)
    const gates = () => out.sent.filter((s) => s[0][1] === 99).length
    const before = gates()

    transport.reset()
    expect(transport.playing).toBe(true)
    expect(transport.positionSeconds).toBe(0)
    expect(transport.currentStep).toBe(0)
    // The first step plays again, without the gate being released and re-raised. The new pass is
    // anchored after the clock pulses already handed to the output (up to 120 ms ahead).
    const restart = out.sent.filter((s) => s[0][1] === 36).at(-1)!
    expect(restart[0]).toEqual([0x90, 36, 100])
    expect(restart[1]).toBeGreaterThanOrEqual(700)
    expect(restart[1]).toBeLessThanOrEqual(820)
    expect(gates()).toBe(before)
    await vi.advanceTimersByTimeAsync(300)
    // The readout is refreshed once per (16 ms) frame, so it may lag the clock by up to one frame.
    const expected = (1000 - restart[1]!) / 1000
    expect(transport.positionSeconds).toBeGreaterThan(expected - 0.02)
    expect(transport.positionSeconds).toBeLessThanOrEqual(expected)
  })

  it('reset while paused returns to the stopped state', async () => {
    const transport = useTransportStore()
    transport.play()
    await vi.advanceTimersByTimeAsync(400)
    transport.pause()
    expect(transport.paused).toBe(true)
    transport.reset()
    expect(transport.paused).toBe(false)
    expect(transport.playing).toBe(false)
    expect(transport.positionSeconds).toBe(0)
    expect(transport.currentStep).toBe(-1)
    // Play now starts from the top again.
    transport.play()
    expect(transport.positionSeconds).toBe(0)
  })

  it('seek puts the cursor on a step and shows it as paused', () => {
    const transport = useTransportStore()
    transport.seekToStep(20)
    expect(transport.playing).toBe(false)
    expect(transport.paused).toBe(true)
    expect(transport.positionSeconds).toBe(2.5)
    expect(transport.currentStep).toBe(20)
    // Playing picks up from there.
    transport.play()
    expect(transport.positionSeconds).toBe(2.5)
    transport.stop()
    // Seeking to the start is the stopped state; past the end lands on the end.
    transport.seekToStep(3)
    transport.seekToStep(0)
    expect(transport.paused).toBe(false)
    expect(transport.currentStep).toBe(-1)
    transport.seek(99)
    expect(transport.positionSeconds).toBe(8)
    transport.seek(-1)
    expect(transport.positionSeconds).toBe(0)
  })

  it('seek while playing jumps there and carries on', async () => {
    const transport = useTransportStore()
    transport.play()
    await vi.advanceTimersByTimeAsync(400)
    transport.seekToStep(40)
    expect(transport.playing).toBe(true)
    expect(transport.positionSeconds).toBe(5)
    // The new pass is anchored after the events already handed to the output (up to 120 ms ahead).
    await vi.advanceTimersByTimeAsync(300)
    expect(transport.positionSeconds).toBeGreaterThan(5.1)
    expect(transport.positionSeconds).toBeLessThanOrEqual(5.3)
    expect([41, 42]).toContain(transport.currentStep)
  })

  it('stop while paused clears the paused position', async () => {
    const transport = useTransportStore()
    transport.play()
    await vi.advanceTimersByTimeAsync(400)
    transport.pause()
    transport.stop()
    expect(transport.paused).toBe(false)
    expect(transport.positionSeconds).toBe(0)
  })

  it('starts over when the song became shorter than the paused position', async () => {
    const song = useSongStore()
    const transport = useTransportStore()
    transport.play()
    await vi.advanceTimersByTimeAsync(5000)
    transport.pause()
    expect(transport.positionSeconds).toBeCloseTo(5.1, 1)
    song.updateSection(song.song.sections[0]!.id, { bars: 1 }) // 2 s long now
    transport.resume()
    expect(transport.playing).toBe(true)
    expect(transport.positionSeconds).toBe(0)
  })

  it('does nothing for a song with no sections', () => {
    const song = useSongStore()
    song.removeSection(song.song.sections[0]!.id)
    const transport = useTransportStore()
    transport.play()
    expect(transport.playing).toBe(false)
  })

  it('recompiles live when the grid changes while playing', async () => {
    const song = useSongStore()
    const transport = useTransportStore()
    const sec = song.song.sections[0]!
    const ch = song.song.channels[1]!.id
    transport.play()
    await vi.advanceTimersByTimeAsync(100)
    song.toggleStep(sec.id, ch, 8) // 1.0 s into the song
    await vi.advanceTimersByTimeAsync(1000)
    expect(out.sent.some((s) => s[0][1] === 37 && s[1] === 1000)).toBe(true)
    expect(transport.playing).toBe(true)
  })

  it('stays on the same beat when the tempo changes while playing', async () => {
    const song = useSongStore()
    const transport = useTransportStore()
    const sec = song.song.sections[0]!
    transport.play()
    await vi.advanceTimersByTimeAsync(3000) // 120 BPM: 6 quarter notes in
    song.updateSection(sec.id, { tempo: 60 })
    await nextTick()
    await vi.advanceTimersByTimeAsync(16)
    // Still about 6 quarter notes in, which is 6 s at 60 BPM, not 3 s (3 quarter notes).
    expect(transport.positionSeconds).toBeGreaterThan(5.9)
    expect(transport.positionSeconds).toBeLessThan(6.3)
    await vi.advanceTimersByTimeAsync(1000)
    // The x16 clock runs on without a hiccup: 31.25 ms apart, then 62.5 ms. The one pulse the
    // change falls in is part old tempo, part new, so it lies between the two; none is shorter
    // than the old spacing or longer than the new.
    const ons = out.sent.filter((s) => s[0][0] === 0x90 && s[0][1] === 98).map((s) => s[1]!)
    const gaps = ons.slice(1).map((at, i) => Math.round((at - ons[i]!) * 1000) / 1000)
    expect(gaps.filter((gap) => gap !== 31.25 && gap !== 62.5).length).toBeLessThanOrEqual(1)
    expect(Math.min(...gaps)).toBe(31.25)
    expect(Math.max(...gaps)).toBe(62.5)
  })

  it('stops at the end when loop is off and resets', async () => {
    const song = useSongStore()
    song.updateSettings({ loop: false })
    const transport = useTransportStore()
    transport.play()
    await vi.advanceTimersByTimeAsync(8100)
    expect(transport.playing).toBe(false)
    expect(transport.positionSeconds).toBe(0)
  })

  it('panic stops and floods note-offs', () => {
    const transport = useTransportStore()
    transport.play()
    transport.panic()
    expect(transport.playing).toBe(false)
    // Stop releases the play gate, then the flood covers 62 outputs, the clock and the play gate again.
    const flood = out.sent.slice(-65).map((s) => s[0])
    expect(out.sent.at(-66)![0]).toEqual([0x80, 99, 0])
    expect(flood[0]).toEqual([0x80, 36, 0])
    expect(flood[61]).toEqual([0x80, 97, 0])
    expect(flood[62]).toEqual([0x80, 98, 0])
    expect(flood[63]).toEqual([0x80, 99, 0])
    expect(flood[64]).toEqual([0xb0, 123, 0])
  })

  it('sends the measure trigger at each bar while playing and releases it on panic', async () => {
    const song = useSongStore()
    const transport = useTransportStore()
    song.updateSettings({ measureTriggerNote: 20 })
    transport.play()
    await vi.advanceTimersByTimeAsync(4500)
    // 4/4 at 120 BPM: bars start every 2 s.
    const ons = out.sent.filter((s) => s[0][0] === 0x90 && s[0][1] === 20).map((s) => s[1])
    expect(ons.length).toBeGreaterThanOrEqual(3)
    expect(ons[1]! - ons[0]!).toBeCloseTo(2000)
    expect(ons[2]! - ons[1]!).toBeCloseTo(2000)
    transport.panic()
    expect(out.sent.at(-2)![0]).toEqual([0x80, 20, 0])
  })

  describe('global reset', () => {
    const NOTE = 20
    const resets = () => out.sent.filter((s) => s[0][1] === NOTE && (s[0][0]! & 0xf0) !== 0xb0)

    it('pulses once on stop, after the play gate has dropped', async () => {
      useSongStore().updateSettings({ globalResetNote: NOTE })
      const transport = useTransportStore()
      transport.play()
      await vi.advanceTimersByTimeAsync(600)
      expect(resets()).toEqual([])
      transport.stop()
      const gateOff = out.sent.find((s) => s[0][0] === 0x80 && s[0][1] === 99)!
      expect(out.sent.slice(-3)).toEqual([
        gateOff,
        [[0x90, NOTE, 100], gateOff[1]],
        [[0x80, NOTE, 0], gateOff[1]! + 20],
      ])
      transport.stop() // already stopped
      expect(resets()).toHaveLength(2)
    })

    it('does not fire on pause, but does on stopping from the pause', async () => {
      useSongStore().updateSettings({ globalResetNote: NOTE })
      const transport = useTransportStore()
      transport.play()
      await vi.advanceTimersByTimeAsync(600)
      transport.pause()
      expect(resets()).toEqual([])
      transport.stop()
      expect(resets().map((s) => s[0][0])).toEqual([0x90, 0x80])
    })

    it('fires once when a non-looping song reaches its end', async () => {
      useSongStore().updateSettings({ globalResetNote: NOTE, loop: false })
      useTransportStore().play()
      await vi.advanceTimersByTimeAsync(8200)
      expect(resets().map((s) => s[0][0])).toEqual([0x90, 0x80])
    })

    it('fires after the note-off flood on panic, and sends nothing when not set', () => {
      const song = useSongStore()
      const transport = useTransportStore()
      transport.play()
      transport.panic()
      expect(resets()).toEqual([])
      song.updateSettings({ globalResetNote: NOTE })
      transport.play()
      transport.panic()
      expect(out.sent.slice(-3).map((s) => s[0])).toEqual([[0xb0, 123, 0], [0x90, NOTE, 100], [0x80, NOTE, 0]])
    })
  })

  it('reacts to loop setting changes while playing', async () => {
    const song = useSongStore()
    const transport = useTransportStore()
    transport.play()
    song.updateSettings({ loop: false })
    await vi.advanceTimersByTimeAsync(8100)
    expect(transport.playing).toBe(false)
  })

  describe('loop points', () => {
    /** Note-ons of the first channel (note 36) as scheduler timestamps. */
    const gateOns = () => out.sent.filter((s) => s[0][0] === 0x90 && s[0][1] === 36).map((s) => s[1])

    it('plays only the bars between the loop points and wraps inside them', async () => {
      const song = useSongStore()
      const transport = useTransportStore()
      const sec = song.song.sections[0]!
      const ch = song.song.channels[0]!.id
      // The default song: four 2 s bars. Gates at 0 s, 2 s (bar 2), 5 s (bar 3) and 6 s (bar 4).
      for (const step of [0, 16, 40, 48]) song.toggleStep(sec.id, ch, step)
      song.setLoopRange(1, 3) // bars 2–3: 2 s to 6 s
      await nextTick()
      expect(transport.positionSeconds).toBe(2)

      transport.play()
      expect(transport.playing).toBe(true)
      expect(transport.positionSeconds).toBe(2)
      expect(transport.currentStep).toBe(16)
      expect(out.sent[0]).toEqual([[0x90, 99, 100], 0]) // the play gate first...
      expect(out.sent[1]).toEqual([[0x90, 36, 100], 0]) // ...then the gate at the loop start
      await vi.advanceTimersByTimeAsync(4100)
      // Bar 2's gate, bar 3's gate, then bar 2's again after the wrap: nothing from bars 1 or 4.
      expect(gateOns()).toEqual([0, 3000, 4000])
      expect(transport.positionSeconds).toBeCloseTo(2.1, 1)
      expect(transport.currentStep).toBe(16)
      // The clock keeps running through the wrap.
      expect(out.sent.filter((s) => s[0][0] === 0x90 && s[0][1] === 98 && s[1]! >= 4000).length).toBeGreaterThan(0)
      transport.stop()
      expect(transport.positionSeconds).toBe(2)
      expect(transport.paused).toBe(false)
    })

    it('plays the range once and stops at its end when loop is off', async () => {
      const song = useSongStore()
      song.updateSettings({ loop: false })
      song.setLoopRange(1, 3)
      const transport = useTransportStore()
      transport.play()
      await vi.advanceTimersByTimeAsync(3900)
      expect(transport.playing).toBe(true)
      await vi.advanceTimersByTimeAsync(200)
      expect(transport.playing).toBe(false)
      expect(transport.paused).toBe(false)
      expect(transport.positionSeconds).toBe(2)
      expect(out.sent.filter((s) => s[0][1] === 99).map((s) => s[0])).toEqual([[0x90, 99, 100], [0x80, 99, 0]])
    })

    it('pauses and resumes inside the range; reset and stop go to the range start', async () => {
      const song = useSongStore()
      song.setLoopRange(1, 3)
      const transport = useTransportStore()
      transport.play()
      await vi.advanceTimersByTimeAsync(1000)
      transport.pause()
      expect(transport.paused).toBe(true)
      // 1 s into the range, plus the events already handed to the output (up to 120 ms).
      const pausedAt = transport.positionSeconds
      expect(pausedAt).toBeGreaterThanOrEqual(3)
      expect(pausedAt).toBeLessThanOrEqual(3.12)
      transport.resume()
      expect(transport.playing).toBe(true)
      expect(transport.positionSeconds).toBe(pausedAt)
      await vi.advanceTimersByTimeAsync(500)
      expect(transport.positionSeconds).toBeCloseTo(pausedAt + 0.5, 1)

      transport.reset()
      expect(transport.playing).toBe(true)
      expect(transport.positionSeconds).toBe(2)
      expect(transport.currentStep).toBe(16)
      await vi.advanceTimersByTimeAsync(500)
      transport.stop()
      expect(transport.playing).toBe(false)
      expect(transport.paused).toBe(false)
      expect(transport.positionSeconds).toBe(2)
    })

    it('starts from the range start when the paused cursor is outside the loop points', async () => {
      const song = useSongStore()
      const transport = useTransportStore()
      transport.play()
      await vi.advanceTimersByTimeAsync(1000)
      transport.pause()
      expect(transport.positionSeconds).toBeCloseTo(1.1, 1)
      song.setLoopRange(1, 3)
      transport.resume()
      expect(transport.positionSeconds).toBe(2)
      expect(transport.currentStep).toBe(16)
    })

    it('seek inside the loop points keeps playing; outside them it pauses there', async () => {
      const song = useSongStore()
      const transport = useTransportStore()
      song.setLoopRange(1, 3) // 2 s to 6 s
      transport.play()
      expect(transport.positionSeconds).toBe(2)
      transport.seekToStep(32)
      expect(transport.playing).toBe(true)
      expect(transport.positionSeconds).toBe(4)
      transport.seekToStep(56)
      expect(transport.playing).toBe(false)
      expect(transport.paused).toBe(true)
      expect(transport.positionSeconds).toBe(7)
      // Stopped, a seek to the range start is the stopped state again.
      transport.seek(2)
      expect(transport.paused).toBe(false)
    })

    it('moves the stopped cursor along with the loop points', async () => {
      const song = useSongStore()
      const transport = useTransportStore()
      expect(transport.positionSeconds).toBe(0)
      song.setLoopRange(2, 3)
      await nextTick()
      expect(transport.positionSeconds).toBe(4)
      expect(transport.currentStep).toBe(-1)
      song.clearLoopRange()
      await nextTick()
      expect(transport.positionSeconds).toBe(0)
    })

    it('carries on inside new loop points set while playing, or restarts when left outside', async () => {
      const song = useSongStore()
      const transport = useTransportStore()
      // A pass that starts over is anchored after the clock pulses already handed to the output,
      // so the cursor may read up to the 120 ms look-ahead behind. One that carries on does so
      // from where those pulses end, so the cursor stays put (the readout itself is refreshed
      // once per 16 ms frame, hence the margin above).
      const expectNear = (expected: number) => {
        expect(transport.positionSeconds).toBeGreaterThan(expected - 0.13)
        expect(transport.positionSeconds).toBeLessThanOrEqual(expected + 0.02)
      }
      song.setLoopRange(0, 2) // 0–4 s
      transport.play()
      await vi.advanceTimersByTimeAsync(3000)
      expectNear(3)
      song.setLoopRange(1, 3) // 2–6 s: the cursor at 3 s is still inside
      await nextTick()
      expect(transport.playing).toBe(true)
      expectNear(3)
      const before = transport.positionSeconds
      await vi.advanceTimersByTimeAsync(2500)
      // Past the old range's end, inside the new one.
      expectNear(before + 2.5)
      song.setLoopRange(3, 4) // 6–8 s: the cursor is left outside, so the range starts over
      await nextTick()
      expect(transport.playing).toBe(true)
      expectNear(6)
      await vi.advanceTimersByTimeAsync(1000)
      expectNear(7)
      const inside = transport.positionSeconds
      song.clearLoopRange() // the whole song: the cursor at 7 s is inside it
      await nextTick()
      expectNear(inside)
      expect(transport.currentStep).toBeGreaterThanOrEqual(54)
    })

    it('picks up grid edits while looping a range', async () => {
      const song = useSongStore()
      const transport = useTransportStore()
      const sec = song.song.sections[0]!
      const ch = song.song.channels[0]!.id
      song.setLoopRange(1, 3)
      transport.play()
      await vi.advanceTimersByTimeAsync(100)
      song.toggleStep(sec.id, ch, 24) // 3 s into the song, 1 s into the range
      await vi.advanceTimersByTimeAsync(1000)
      expect(gateOns()).toEqual([1000])
      expect(transport.playing).toBe(true)
    })

    it('plays the whole song once the loop points are cleared', async () => {
      const song = useSongStore()
      const transport = useTransportStore()
      const sec = song.song.sections[0]!
      const ch = song.song.channels[0]!.id
      song.toggleStep(sec.id, ch, 0)
      song.setLoopRange(1, 3)
      song.clearLoopRange()
      transport.play()
      expect(transport.positionSeconds).toBe(0)
      expect(out.sent[1]).toEqual([[0x90, 36, 100], 0])
    })
  })

  describe('sync output', () => {
    let sync: ReturnType<typeof fakeOutput>
    const data = () => sync.sent.map((s) => s[0])
    const ticks = () => sync.sent.filter((s) => s[0][0] === 0xf8).map((s) => s[1]!)

    beforeEach(async () => {
      sync = fakeOutput()
      sync.id = 'sync'
      const midi = useMidiStore()
      midi.reset()
      const outputs = new Map<string, MidiOutputLike>([
        ['o', out],
        ['sync', sync],
      ])
      await midi.requestAccess(async () => ({ outputs, onstatechange: null }))
      midi.selectOutput('o')
      midi.selectSyncOutput('sync')
    })

    it('sends Start, then a clock tick every 24th of a quarter note while playing, then Stop', async () => {
      const transport = useTransportStore()
      transport.play()
      expect(sync.sent[0]).toEqual([[0xfa], 0])
      await vi.advanceTimersByTimeAsync(1000)
      const t = ticks()
      // 120 BPM: 24 ticks per 500 ms quarter note, one every 20.83 ms, the first on the Start.
      expect(t[0]).toBe(0)
      expect(t[1]).toBeCloseTo(1000 / 48, 6)
      expect(t[24]).toBeCloseTo(500, 6)
      expect(t.filter((at) => at < 1000)).toHaveLength(48)
      // Only real-time messages reach the sync output, and no tick reaches the module.
      expect(data().every((d) => d[0] === 0xfa || d[0] === 0xf8)).toBe(true)
      expect(out.sent.some((s) => s[0][0] === 0xf8)).toBe(false)
      transport.stop()
      // Stop follows the last message already handed to either output (a clock pulse's note-off
      // at 1109.375 ms), so no tick trails after it.
      expect(sync.sent.at(-1)).toEqual([[0xfc], 1109.375])
      expect(Math.max(...ticks())).toBeLessThan(1109.375)
      const count = sync.sent.length
      transport.stop()
      await vi.advanceTimersByTimeAsync(500)
      // A second stop says nothing more, and the clock stays silent while stopped.
      expect(sync.sent).toHaveLength(count)
    })

    it('pauses with Stop and resumes with Song Position Pointer then Continue', async () => {
      const transport = useTransportStore()
      transport.play()
      await vi.advanceTimersByTimeAsync(600)
      transport.pause()
      // The pause lands on the last event handed to the outputs, at 718.75 ms.
      expect(sync.sent.at(-1)).toEqual([[0xfc], 718.75])
      const before = sync.sent.length
      transport.resume()
      // 0.71875 s at 120 BPM is 5.75 MIDI beats (sixteenths), between two of them. The pointer
      // names the next one, beat 6 at 0.75 s, and Continue waits until a millisecond before the
      // tick that falls on it (31.25 ms on), so the receiver comes in exactly in place.
      expect(sync.sent.slice(before, before + 2)).toEqual([
        [[0xf2, 6, 0], 600],
        [[0xfb], 630.25],
      ])
      await vi.advanceTimersByTimeAsync(100)
      const after = sync.sent.slice(before + 2).filter((s) => s[0][0] === 0xf8).map((s) => s[1]!)
      // The ticks pick up with the first one after the pause point (the 36th overall, 10.42 ms
      // on); the next but one is the 37th, on beat 6, right after the Continue.
      expect(after[0]).toBeCloseTo(600 + (35 * 1000) / 48 - 718.75, 6)
      expect(after[1]).toBeCloseTo(631.25, 6)
      expect(after.filter((at) => at > 630.25 && at < 631.25)).toEqual([])
    })

    it('resumes with Continue straight away when the pause point is on a sixteenth', async () => {
      const transport = useTransportStore()
      transport.seek(1.25) // 2.5 quarter notes: MIDI beat 10
      transport.play()
      expect(sync.sent.slice(0, 3)).toEqual([
        [[0xf2, 10, 0], 0],
        [[0xfb], 0],
        [[0xf8], 0],
      ])
    })

    it('holds Stop back behind a Continue that is still on its way', async () => {
      const transport = useTransportStore()
      transport.seek(0.51) // just past beat 4: Continue waits for beat 5, at 0.625 s
      transport.play()
      expect(sync.sent.slice(0, 2).map((s) => s[0])).toEqual([[0xf2, 5, 0], [0xfb]])
      expect(sync.sent[0]![1]).toBe(0)
      expect(sync.sent[1]![1]).toBeCloseTo(114, 6)
      await vi.advanceTimersByTimeAsync(10)
      transport.pause()
      const stop = sync.sent.at(-1)!
      expect(stop[0]).toEqual([0xfc])
      // After the Continue, or the receiver would start up on its own once we have stopped.
      expect(stop[1]).toBeGreaterThan(sync.sent[1]![1]!)
      // A restart is held back the same way.
      transport.seek(0.51)
      transport.play()
      await vi.advanceTimersByTimeAsync(10)
      const mark = sync.sent.length
      const pending = sync.sent.filter((s) => s[0][0] === 0xfb).at(-1)![1]!
      transport.seek(1.01)
      const restart = sync.sent.slice(mark, mark + 3)
      expect(restart.map((s) => s[0])).toEqual([[0xfc], [0xf2, 9, 0], [0xfb]])
      expect(restart[0]![1]).toBeGreaterThan(pending)
      expect(restart[2]![1]).toBeGreaterThanOrEqual(restart[0]![1]!)
    })

    it('keeps a clock follower in step with the song through a tempo change while playing', async () => {
      const song = useSongStore()
      const transport = useTransportStore()
      transport.play()
      await vi.advanceTimersByTimeAsync(3000)
      song.updateSection(song.song.sections[0]!.id, { tempo: 90 })
      await nextTick()
      await vi.advanceTimersByTimeAsync(2000)
      await vi.advanceTimersByTimeAsync(16)
      // A receiver counts 24 ticks to the quarter note from the Start; that count has to agree
      // with where the song is, in quarter notes at its new tempo.
      const now = Date.now()
      const counted = ticks().filter((at) => at <= now).length / 24
      const quarters = transport.positionSeconds * (90 / 60)
      expect(Math.abs(counted - quarters)).toBeLessThan(0.08)
      // And the ticks never bunch up or leave a hole at the change.
      const t = ticks()
      const gaps = t.slice(1).map((at, i) => at - t[i]!)
      expect(Math.min(...gaps)).toBeGreaterThan(20.8)
      expect(Math.max(...gaps)).toBeLessThan(27.8)
    })

    it('restarts the sync after the queued ticks on reset and on seek while playing', async () => {
      const transport = useTransportStore()
      transport.play()
      await vi.advanceTimersByTimeAsync(700)
      const before = sync.sent.length
      transport.reset()
      // Stop, Start and the first tick of the new pass share one timestamp, after everything
      // already handed to the outputs (up to the 120 ms look-ahead), so a receiver counting
      // ticks from the Start counts exactly the new pass.
      const restart = sync.sent.slice(before, before + 3)
      expect(restart.map((s) => s[0])).toEqual([[0xfc], [0xfa], [0xf8]])
      const at = restart[0]![1]!
      expect(at).toBeGreaterThanOrEqual(700)
      expect(at).toBeLessThanOrEqual(820)
      expect(restart.map((s) => s[1])).toEqual([at, at, at])

      await vi.advanceTimersByTimeAsync(400)
      const mark = sync.sent.length
      transport.seekToStep(40) // 5 s: 10 quarter notes, 40 MIDI beats
      expect(sync.sent.slice(mark, mark + 3).map((s) => s[0])).toEqual([[0xfc], [0xf2, 40, 0], [0xfb]])
      expect(transport.playing).toBe(true)
    })

    it('gives a loop range its position in the whole song, and Start only from the top', async () => {
      const song = useSongStore()
      song.setLoopRange(1, 3) // bars 2–3: 2 s in, 4 quarter notes, 16 MIDI beats
      const transport = useTransportStore()
      transport.play()
      expect(data().slice(0, 2)).toEqual([[0xf2, 16, 0], [0xfb]])
      await vi.advanceTimersByTimeAsync(4100)
      // Through the wrap the clock just keeps ticking: the receiver is not moved back.
      expect(data().filter((d) => d[0] !== 0xf8)).toEqual([[0xf2, 16, 0], [0xfb]])
      transport.stop()
      song.setLoopRange(0, 2)
      await nextTick()
      const mark = sync.sent.length
      transport.play()
      expect(sync.sent[mark]![0]).toEqual([0xfa])
    })

    it('feeds a sync output chosen while playing from where the song is, and drops one deselected', async () => {
      const midi = useMidiStore()
      midi.selectSyncOutput(null)
      const transport = useTransportStore()
      transport.play()
      await vi.advanceTimersByTimeAsync(500)
      expect(sync.sent).toEqual([])
      midi.selectSyncOutput('sync')
      await nextTick()
      // The running pass is stopped and restarted in place, where the events already handed to
      // the output end (0.609 s, between MIDI beats 4 and 5): the receiver comes in on beat 5.
      expect(data().slice(0, 3)).toEqual([[0xfc], [0xf2, 5, 0], [0xfb]])
      expect(sync.sent[0]![1]).toBe(609.375)
      expect(sync.sent[2]![1]).toBeCloseTo(624, 6)
      await vi.advanceTimersByTimeAsync(500)
      // The first tick is the one on beat 5, a millisecond after the Continue.
      expect(ticks()[0]).toBeCloseTo(625, 6)
      expect(ticks().length).toBeGreaterThan(20)
      expect(transport.playing).toBe(true)
      midi.selectSyncOutput(null)
      await nextTick()
      const count = sync.sent.length
      await vi.advanceTimersByTimeAsync(500)
      expect(sync.sent).toHaveLength(count)
      expect(transport.playing).toBe(true)
    })

    it('sends one Stop from panic, playing or not', () => {
      const transport = useTransportStore()
      transport.panic()
      expect(data()).toEqual([[0xfc]])
      transport.play()
      const before = sync.sent.length
      transport.panic()
      expect(sync.sent.slice(before).map((s) => s[0])).toEqual([[0xfc]])
    })

    it('sends nothing for a song that cannot play', () => {
      const song = useSongStore()
      song.removeSection(song.song.sections[0]!.id)
      useTransportStore().play()
      expect(sync.sent).toEqual([])
    })
  })
})
