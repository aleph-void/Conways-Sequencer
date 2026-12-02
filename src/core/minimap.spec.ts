import { describe, expect, it } from 'vitest'
import { barToStep, clampStart, fractionAt, isReversed, isVertical, measureView, type Box } from './minimap'
import { createSection } from './song'
import { buildTimeline } from './timing'

const box = (left: number, top: number, width: number, height: number): Box => ({
  left,
  top,
  right: left + width,
  bottom: top + height,
})

describe('orientation', () => {
  it('tells vertical and reversed orientations apart', () => {
    expect(['ltr', 'rtl', 'ttb', 'btt'].map((o) => isVertical(o as 'ltr'))).toEqual([false, false, true, true])
    expect(['ltr', 'rtl', 'ttb', 'btt'].map((o) => isReversed(o as 'ltr'))).toEqual([false, true, false, true])
  })
})

describe('measureView', () => {
  // 100 steps of 10px behind a 50px header, in a scroller that shows 250px along the track.
  const scroller = box(0, 0, 250, 250)

  it('finds the steps in view from how far the tracks have scrolled', () => {
    expect(measureView('ltr', scroller, box(0, 0, 1050, 250), 50, 100)).toEqual({ start: 0, span: 20, cell: 10 })
    expect(measureView('ltr', scroller, box(-300, 0, 1050, 250), 50, 100)).toEqual({ start: 30, span: 20, cell: 10 })
    expect(measureView('rtl', scroller, box(-500, 0, 1050, 250), 50, 100)).toEqual({ start: 30, span: 20, cell: 10 })
    expect(measureView('ttb', scroller, box(0, -300, 250, 1050), 50, 100)).toEqual({ start: 30, span: 20, cell: 10 })
    expect(measureView('btt', scroller, box(0, -500, 250, 1050), 50, 100)).toEqual({ start: 30, span: 20, cell: 10 })
  })

  it('keeps the view inside the song', () => {
    // Scrolled past the end (rubber-banding) and a song shorter than the scroller.
    expect(measureView('ltr', scroller, box(-900, 0, 1050, 250), 50, 100)).toEqual({ start: 80, span: 20, cell: 10 })
    expect(measureView('ltr', scroller, box(0, 0, 150, 250), 50, 10)).toEqual({ start: 0, span: 10, cell: 10 })
  })

  it('is null without a layout or a song', () => {
    expect(measureView('ltr', box(0, 0, 0, 0), box(0, 0, 0, 0), 0, 100)).toBeNull()
    expect(measureView('ltr', scroller, box(0, 0, 1050, 250), 50, 0)).toBeNull()
  })
})

describe('clampStart', () => {
  it('stops the view at either end of the song', () => {
    expect(clampStart(-5, 20, 100)).toBe(0)
    expect(clampStart(50, 20, 100)).toBe(50)
    expect(clampStart(95, 20, 100)).toBe(80)
    expect(clampStart(5, 20, 10)).toBe(0)
  })
})

describe('fractionAt', () => {
  const strip = box(100, 10, 200, 400)

  it('reads the pointer along the way the tracks run', () => {
    expect(fractionAt('ltr', strip, 150, 0)).toBe(0.25)
    expect(fractionAt('rtl', strip, 150, 0)).toBe(0.75)
    expect(fractionAt('ttb', strip, 0, 110)).toBe(0.25)
    expect(fractionAt('btt', strip, 0, 110)).toBe(0.75)
  })

  it('clamps to the strip and survives a strip with no size', () => {
    expect(fractionAt('ltr', strip, 0, 0)).toBe(0)
    expect(fractionAt('ltr', strip, 999, 0)).toBe(1)
    expect(fractionAt('ltr', box(0, 0, 0, 0), 5, 5)).toBe(0)
  })
})

describe('barToStep', () => {
  it('maps a bar on the whole-song axis to its first step', () => {
    const timeline = buildTimeline({
      sections: [
        createSection({ bars: 2 }),
        createSection({ bars: 2, timeSignature: { beats: 3, unit: 4 } }),
      ],
    })
    expect(barToStep(timeline, 0)).toBe(0)
    expect(barToStep(timeline, 1)).toBe(16)
    expect(barToStep(timeline, 2)).toBe(32)
    expect(barToStep(timeline, 3)).toBe(44)
    // The end of the last bar (a loop's end is exclusive) and anything past it.
    expect(barToStep(timeline, 4)).toBe(56)
    expect(barToStep(timeline, 9)).toBe(56)
    expect(barToStep([], 0)).toBe(0)
  })
})
