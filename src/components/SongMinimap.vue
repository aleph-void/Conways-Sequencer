<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch, watchEffect } from 'vue'
import { trackHue } from '../core/colors'
import {
  barToStep,
  clampStart,
  fractionAt,
  isReversed,
  isVertical,
  measureView,
  type MinimapView,
} from '../core/minimap'
import { isChannelSilenced } from '../core/song'
import { useSongStore } from '../stores/song'
import { useTransportStore } from '../stores/transport'
import { useUiStore } from '../stores/ui'

/**
 * The whole song in one strip, like the minimap beside a code editor: every track's gates
 * drawn small, the sections named along one edge, the loop and the cursor marked, and a box
 * over the part the grid is showing. A press anywhere brings that part of the song into
 * view; dragging (the box, or from anywhere) scrolls the grid along with the pointer. The
 * strip runs the way the tracks do: across the top for horizontal tracks, down the side for
 * vertical ones, mirrored for right to left and bottom to top.
 */
const props = defineProps<{
  /** The grid's scroller, which this reads the view from and scrolls. */
  scroller: HTMLElement | null
}>()

const store = useSongStore()
const transport = useTransportStore()
const ui = useUiStore()

const orientation = computed(() => ui.trackOrientation)
const vertical = computed(() => isVertical(orientation.value))
const reversed = computed(() => isReversed(orientation.value))
const steps = computed(() => store.stepTotal)

/** Thickness of the section band along one edge, and of the tracks drawn beside it. */
const BAND = 13
const tracksThickness = computed(() => Math.min(96, Math.max(24, store.song.channels.length * 4)))
const thickness = computed(() => BAND + tracksThickness.value)

const root = ref<HTMLElement | null>(null)
const canvas = ref<HTMLCanvasElement | null>(null)

// ---- the view ---------------------------------------------------------------
const view = ref<MinimapView | null>(null)

function clientBox(el: HTMLElement) {
  const rect = el.getBoundingClientRect()
  const left = rect.left + el.clientLeft
  const top = rect.top + el.clientTop
  return { left, top, right: left + el.clientWidth, bottom: top + el.clientHeight }
}

function measure(): MinimapView | null {
  const el = props.scroller
  const tracks = el?.querySelector<HTMLElement>('.tracks')
  const corner = tracks?.querySelector<HTMLElement>('.corner')
  if (!el || !tracks || !corner) return (view.value = null)
  const head = corner.getBoundingClientRect()
  view.value = measureView(
    orientation.value,
    clientBox(el),
    tracks.getBoundingClientRect(),
    vertical.value ? head.height : head.width,
    steps.value,
  )
  return view.value
}

/** Scroll the grid so that `start` is its first step in view (as near as the song allows). */
function scrollToStep(start: number) {
  const el = props.scroller
  const now = measure()
  if (!el || !now) return
  const delta = (clampStart(start, now.span, steps.value) - now.start) * now.cell * (reversed.value ? -1 : 1)
  if (vertical.value) el.scrollTop += delta
  else el.scrollLeft += delta
  measure()
}

/** A span of steps as a position along the strip. */
function along(start: number, length: number) {
  const total = steps.value || 1
  const offset = `${(start / total) * 100}%`
  const size = `${(length / total) * 100}%`
  if (vertical.value) return reversed.value ? { bottom: offset, height: size } : { top: offset, height: size }
  return reversed.value ? { right: offset, width: size } : { left: offset, width: size }
}

const viewportStyle = computed(() => (view.value ? along(view.value.start, view.value.span) : null))
const playheadStyle = computed(() => (transport.currentStep >= 0 ? along(transport.currentStep, 0) : null))

/** How far through the song the view is, for assistive technology. */
const percent = computed(() => {
  const now = view.value
  const range = now ? steps.value - now.span : 0
  return now && range > 0 ? Math.round((now.start / range) * 100) : 0
})

// ---- pointer and keys -------------------------------------------------------
/** While dragging: how far into the view (in steps) the pointer took hold. */
let grab: number | null = null

function stepAt(event: PointerEvent): number {
  const rect = root.value!.getBoundingClientRect()
  return fractionAt(orientation.value, rect, event.clientX, event.clientY) * steps.value
}

function press(event: PointerEvent) {
  if (event.button !== 0) return
  const now = measure()
  if (!now) return
  event.preventDefault()
  root.value?.setPointerCapture?.(event.pointerId)
  const at = stepAt(event)
  // On the box the grip stays where it took hold; anywhere else the view centres on the pointer.
  grab = at >= now.start && at <= now.start + now.span ? at - now.start : now.span / 2
  scrollToStep(at - grab)
}

function drag(event: PointerEvent) {
  if (grab === null) return
  scrollToStep(stepAt(event) - grab)
}

function release() {
  grab = null
}

/** Arrows nudge the view, Page Up and Down move it a screen, Home and End go to the ends. */
function key(event: KeyboardEvent) {
  const now = measure()
  if (!now) return
  const backward = reversed.value ? ['ArrowRight', 'ArrowDown'] : ['ArrowLeft', 'ArrowUp']
  const forward = reversed.value ? ['ArrowLeft', 'ArrowUp'] : ['ArrowRight', 'ArrowDown']
  let start: number
  if (backward.includes(event.key)) start = now.start - now.span / 4
  else if (forward.includes(event.key)) start = now.start + now.span / 4
  else if (event.key === 'PageUp') start = now.start - now.span
  else if (event.key === 'PageDown') start = now.start + now.span
  else if (event.key === 'Home') start = 0
  else if (event.key === 'End') start = steps.value
  else return
  event.preventDefault()
  scrollToStep(start)
}

// ---- drawing ----------------------------------------------------------------
/** The strip's size in CSS pixels; zero until it is laid out (and always in jsdom). */
const size = ref({ width: 0, height: 0 })

function draw() {
  const el = canvas.value
  const { width, height } = size.value
  if (!el || !root.value || width <= 0 || height <= 0) return
  const context = el.getContext('2d')
  if (!context) return
  const ratio = window.devicePixelRatio || 1
  el.width = Math.round(width * ratio)
  el.height = Math.round(height * ratio)
  context.setTransform(ratio, 0, 0, ratio, 0, 0)

  const css = getComputedStyle(root.value)
  const color = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback
  const total = steps.value || 1
  const length = vertical.value ? height : width
  const across = vertical.value ? width : height

  /** Fill steps `from`..`to` along the strip, between `a` and `b` pixels across it. */
  const fill = (from: number, to: number, a: number, b: number, minimum = 1) => {
    let start = Math.floor((from / total) * length)
    const extent = Math.max(Math.ceil((to / total) * length) - start, minimum)
    if (reversed.value) start = length - start - extent
    if (vertical.value) context.fillRect(a, start, b - a, extent)
    else context.fillRect(start, a, extent, b - a)
  }

  context.fillStyle = color('--bg', '#0a0a0f')
  context.fillRect(0, 0, width, height)

  // Sections: a band along one edge, shaded alternately, with a line where each one starts.
  store.timeline.forEach((timing, index) => {
    const end = timing.startStep + timing.stepCount
    context.fillStyle = color(index % 2 ? '--bg-elev' : '--bg-surface', '#1a1a24')
    fill(timing.startStep, end, 0, BAND)
    if (index % 2) {
      context.fillStyle = 'rgba(255, 255, 255, 0.025)'
      fill(timing.startStep, end, BAND, across)
    }
  })

  // The loop: lit along the band's inner edge and washed over the tracks.
  const loop = store.song.settings.loopRange
  if (loop) {
    const from = barToStep(store.timeline, loop.start)
    const to = barToStep(store.timeline, loop.end)
    context.fillStyle = color('--accent-soft', 'rgba(139, 92, 246, 0.12)')
    fill(from, to, BAND, across)
    context.fillStyle = color('--accent-light', '#8b5cf6')
    fill(from, to, BAND - 3, BAND)
  }

  // Gates, one thin lane per track in the track's own colour.
  const channels = store.song.channels
  const lane = (across - BAND) / Math.max(1, channels.length)
  channels.forEach((channel, row) => {
    const silenced = isChannelSilenced(channel, channels)
    context.fillStyle = silenced ? `oklch(52% 0.11 ${trackHue(row)} / 0.55)` : `oklch(70% 0.17 ${trackHue(row)})`
    const a = BAND + row * lane
    const b = Math.max(a + 1, a + lane - (lane >= 3 ? 1 : 0))
    for (const timing of store.timeline) {
      const section = store.song.sections[timing.index]
      for (const step of section?.steps[channel.id] ?? []) fill(timing.startStep + step, timing.startStep + step + 1, a, b)
    }
  })

  // Section starts and, where there is room along a horizontal strip, their names.
  context.font = '10px system-ui, sans-serif'
  context.textBaseline = 'middle'
  store.timeline.forEach((timing, index) => {
    context.fillStyle = color('--accent', '#6d28d9')
    fill(timing.startStep, timing.startStep, 0, across, index === 0 ? 0 : 1)
    if (vertical.value) return
    const from = (timing.startStep / total) * length
    const extent = (timing.stepCount / total) * length
    const left = reversed.value ? length - from - extent : from
    if (extent < 24) return
    context.save()
    context.beginPath()
    context.rect(left, 0, extent - 2, BAND)
    context.clip()
    context.fillStyle = color('--text-dim', '#a1a1aa')
    context.fillText(store.song.sections[timing.index]?.name ?? '', left + 4, BAND / 2 - 1)
    context.restore()
  })
}

// Redraw when the song, the orientation or the strip's size changes (the reads above are tracked).
watchEffect(draw, { flush: 'post' })

// ---- keeping up with the grid -------------------------------------------------
let observer: ResizeObserver | null = null
let watched: HTMLElement | null = null

function resized() {
  const rect = root.value?.getBoundingClientRect()
  if (rect && (rect.width !== size.value.width || rect.height !== size.value.height)) {
    size.value = { width: rect.width, height: rect.height }
  }
  measure()
}

function follow(el: HTMLElement | null) {
  watched?.removeEventListener('scroll', measure)
  if (watched) observer?.unobserve(watched)
  watched = el
  if (el) {
    el.addEventListener('scroll', measure, { passive: true })
    observer?.observe(el)
    const tracks = el.querySelector('.tracks')
    if (tracks) observer?.observe(tracks)
  }
  measure()
}

onMounted(() => {
  if (typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(resized)
    observer.observe(root.value!)
  }
  window.addEventListener('resize', resized)
  follow(props.scroller)
  resized()
})

onBeforeUnmount(() => {
  watched?.removeEventListener('scroll', measure)
  window.removeEventListener('resize', resized)
  observer?.disconnect()
})

watch(() => props.scroller, follow)
// The grid is laid out again after these change; measure once it has been.
watch([orientation, steps, () => store.song.channels.length], resized, { flush: 'post' })
</script>

<template>
  <div
    ref="root"
    class="minimap"
    :class="[vertical ? 'vertical' : 'horizontal']"
    :style="{ '--thickness': `${thickness}px` }"
    role="scrollbar"
    tabindex="0"
    aria-label="Song overview"
    :aria-orientation="vertical ? 'vertical' : 'horizontal'"
    aria-valuemin="0"
    aria-valuemax="100"
    :aria-valuenow="percent"
    title="The whole song: click or drag to bring another part of it into view"
    data-testid="minimap"
    @pointerdown="press"
    @pointermove="drag"
    @pointerup="release"
    @pointercancel="release"
    @keydown="key"
  >
    <canvas ref="canvas" aria-hidden="true" />
    <div v-if="playheadStyle" class="playhead" :style="playheadStyle" data-testid="minimap-playhead" />
    <div v-if="viewportStyle" class="viewport" :style="viewportStyle" data-testid="minimap-viewport" />
  </div>
</template>

<style scoped>
.minimap {
  position: relative;
  flex: 0 0 var(--thickness);
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg);
  cursor: pointer;
  user-select: none;
  /* A finger drags the view box rather than panning the page. */
  touch-action: none;
  -webkit-tap-highlight-color: transparent;
}

.minimap.horizontal {
  height: var(--thickness);
}

.minimap.vertical {
  width: var(--thickness);
}

.minimap:focus-visible {
  outline: 2px solid var(--accent-light);
  outline-offset: 1px;
}

canvas {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  display: block;
}

/* The part of the song the grid is showing. */
.viewport {
  position: absolute;
  box-sizing: border-box;
  min-width: 4px;
  min-height: 4px;
  background: rgba(255, 255, 255, 0.1);
  border: 1px solid var(--accent-bright);
  border-radius: 3px;
  cursor: grab;
}

.minimap:active .viewport {
  cursor: grabbing;
  background: rgba(255, 255, 255, 0.16);
}

.playhead {
  position: absolute;
  background: var(--text);
  pointer-events: none;
}

.horizontal .viewport,
.horizontal .playhead {
  top: 0;
  bottom: 0;
}

.vertical .viewport,
.vertical .playhead {
  left: 0;
  right: 0;
}

.horizontal .playhead {
  min-width: 1px;
}

.vertical .playhead {
  min-height: 1px;
}
</style>
