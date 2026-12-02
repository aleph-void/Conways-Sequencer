/**
 * Geometry for the song overview (the minimap shown with the full-screen gate editor).
 *
 * The overview draws the whole song along one strip and marks the part the grid is showing.
 * Everything here is counted in steps on the whole-song step axis, so it reads the same
 * whichever way the tracks run; the component turns pixels into steps and back.
 */
import { clamp } from './song'
import type { SectionTiming } from './timing'

export type MinimapOrientation = 'ltr' | 'rtl' | 'ttb' | 'btt'

/** The edges of a box in viewport pixels, as `getBoundingClientRect` gives them. */
export interface Box {
  left: number
  right: number
  top: number
  bottom: number
}

/** The part of the song the grid is showing. */
export interface MinimapView {
  /** First step in view (fractional: a step may be half scrolled away). */
  start: number
  /** How many steps fit in view. */
  span: number
  /** Pixels per step in the grid, to turn a distance in steps back into a scroll. */
  cell: number
}

export function isVertical(orientation: MinimapOrientation): boolean {
  return orientation === 'ttb' || orientation === 'btt'
}

/** Whether time runs against the axis (right to left, bottom to top). */
export function isReversed(orientation: MinimapOrientation): boolean {
  return orientation === 'rtl' || orientation === 'btt'
}

/**
 * Work out which steps are in view from where the grid's content sits inside its scroller.
 * `scroller` is the scroller's client box (inside its borders and scrollbars), `tracks` the
 * box of everything it scrolls, and `head` the length of the channel headers, which stay put
 * at the start of the time axis and cover that much of the view. Measuring boxes rather than
 * reading scroll offsets keeps this independent of where a browser puts the scroll origin of
 * a right-to-left or reversed scroller. Returns null without a layout (nothing has a size).
 */
export function measureView(
  orientation: MinimapOrientation,
  scroller: Box,
  tracks: Box,
  head: number,
  steps: number,
): MinimapView | null {
  const vertical = isVertical(orientation)
  const length = (vertical ? tracks.bottom - tracks.top : tracks.right - tracks.left) - head
  if (steps <= 0 || !(length > 0)) return null
  const cell = length / steps
  const room = (vertical ? scroller.bottom - scroller.top : scroller.right - scroller.left) - head
  let scrolled: number
  switch (orientation) {
    case 'ltr':
      scrolled = scroller.left - tracks.left
      break
    case 'rtl':
      scrolled = tracks.right - scroller.right
      break
    case 'ttb':
      scrolled = scroller.top - tracks.top
      break
    case 'btt':
      scrolled = tracks.bottom - scroller.bottom
      break
  }
  const span = clamp(room / cell, 0, steps)
  return { start: clamp(scrolled / cell, 0, steps - span), span, cell }
}

/** The furthest the view can start so that it still ends inside the song. */
export function clampStart(start: number, span: number, steps: number): number {
  return clamp(start, 0, Math.max(0, steps - span))
}

/**
 * Where along the strip a pointer is, as a fraction of the song (0 its start, 1 its end).
 * Without a layout (no size) the pointer counts as the start.
 */
export function fractionAt(orientation: MinimapOrientation, strip: Box, x: number, y: number): number {
  let fraction: number
  switch (orientation) {
    case 'ltr':
      fraction = (x - strip.left) / (strip.right - strip.left)
      break
    case 'rtl':
      fraction = (strip.right - x) / (strip.right - strip.left)
      break
    case 'ttb':
      fraction = (y - strip.top) / (strip.bottom - strip.top)
      break
    case 'btt':
      fraction = (strip.bottom - y) / (strip.bottom - strip.top)
      break
  }
  return Number.isFinite(fraction) ? clamp(fraction, 0, 1) : 0
}

/** The step a bar on the whole-song bar axis starts on; the end of the song past the last bar. */
export function barToStep(timeline: readonly SectionTiming[], bar: number): number {
  let end = 0
  for (const timing of timeline) {
    const bars = timing.stepCount / timing.stepsPerBar
    if (bar < timing.startBar + bars) return timing.startStep + Math.max(0, bar - timing.startBar) * timing.stepsPerBar
    end = timing.startStep + timing.stepCount
  }
  return end
}
