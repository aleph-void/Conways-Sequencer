import { enableAutoUnmount, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useSongStore } from '../stores/song'
import { useUiStore } from '../stores/ui'
import SongMinimap from './SongMinimap.vue'

enableAutoUnmount(afterEach)

const rect = (left: number, top: number, width: number, height: number) =>
  ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect

/**
 * jsdom lays nothing out, so this stands in for the grid: a scroller showing 250px of tracks
 * that are 10px a step behind a 50px header, whose content moves as it is scrolled.
 */
function fakeGrid(steps: number, vertical = false) {
  const scroller = document.createElement('div')
  const tracks = document.createElement('div')
  const corner = document.createElement('div')
  tracks.className = 'tracks'
  corner.className = 'corner'
  tracks.append(corner)
  scroller.append(tracks)
  const length = 50 + steps * 10
  Object.defineProperty(scroller, 'clientWidth', { value: 250 })
  Object.defineProperty(scroller, 'clientHeight', { value: 250 })
  scroller.getBoundingClientRect = () => rect(0, 0, 250, 250)
  corner.getBoundingClientRect = () => rect(0, 0, 50, 50)
  tracks.getBoundingClientRect = () =>
    vertical ? rect(0, -scroller.scrollTop, 250, length) : rect(-scroller.scrollLeft, 0, length, 250)
  return scroller
}

function mountMinimap(scroller: HTMLElement | null, vertical = false) {
  const wrapper = mount(SongMinimap, { props: { scroller }, attachTo: document.body })
  // The strip itself: 640px along the song, so a step is 10px on it too.
  wrapper.element.getBoundingClientRect = () => (vertical ? rect(0, 0, 37, 640) : rect(0, 0, 640, 37))
  return wrapper
}

async function pointer(wrapper: ReturnType<typeof mount>, type: string, init: PointerEventInit = {}) {
  wrapper.element.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, ...init }))
  await nextTick()
}

describe('SongMinimap', () => {
  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
  })

  it('marks the part of the song the grid is showing', async () => {
    const scroller = fakeGrid(64)
    const wrapper = mountMinimap(scroller)
    await nextTick()
    const viewport = wrapper.get('[data-testid="minimap-viewport"]').element as HTMLElement
    expect(viewport.style.left).toBe('0%')
    expect(viewport.style.width).toBe('31.25%')
    expect(wrapper.attributes('aria-valuenow')).toBe('0')

    scroller.scrollLeft = 220
    scroller.dispatchEvent(new Event('scroll'))
    await nextTick()
    expect(viewport.style.left).toBe('34.375%')
    expect(wrapper.attributes('aria-valuenow')).toBe('50')
  })

  it('shows no view without a grid to read it from', async () => {
    const wrapper = mountMinimap(null)
    await nextTick()
    expect(wrapper.find('[data-testid="minimap-viewport"]').exists()).toBe(false)
    await pointer(wrapper, 'pointerdown', { clientX: 480 })
    await wrapper.trigger('keydown', { key: 'End' })
  })

  it('centres the view on a press and follows a drag', async () => {
    const scroller = fakeGrid(64)
    const wrapper = mountMinimap(scroller)
    await pointer(wrapper, 'pointerdown', { clientX: 480 })
    expect(scroller.scrollLeft).toBe(380)
    await pointer(wrapper, 'pointermove', { clientX: 320 })
    expect(scroller.scrollLeft).toBe(220)
    // Past the end of the song the view stops at the end.
    await pointer(wrapper, 'pointermove', { clientX: 9999 })
    expect(scroller.scrollLeft).toBe(440)
    await pointer(wrapper, 'pointerup')
    await pointer(wrapper, 'pointermove', { clientX: 100 })
    expect(scroller.scrollLeft).toBe(440)

    // A press on the box keeps hold of it where it was taken.
    await pointer(wrapper, 'pointerdown', { clientX: 460 })
    expect(scroller.scrollLeft).toBe(440)
    await pointer(wrapper, 'pointermove', { clientX: 360 })
    expect(scroller.scrollLeft).toBe(340)
    await pointer(wrapper, 'pointercancel')

    // Only the main button navigates.
    await pointer(wrapper, 'pointerdown', { clientX: 0, button: 2 })
    expect(scroller.scrollLeft).toBe(340)
  })

  it('moves the view with the keyboard', async () => {
    const scroller = fakeGrid(64)
    const wrapper = mountMinimap(scroller)
    await wrapper.trigger('keydown', { key: 'End' })
    expect(scroller.scrollLeft).toBe(440)
    await wrapper.trigger('keydown', { key: 'Home' })
    expect(scroller.scrollLeft).toBe(0)
    await wrapper.trigger('keydown', { key: 'PageDown' })
    expect(scroller.scrollLeft).toBe(200)
    await wrapper.trigger('keydown', { key: 'ArrowRight' })
    expect(scroller.scrollLeft).toBe(250)
    await wrapper.trigger('keydown', { key: 'ArrowLeft' })
    await wrapper.trigger('keydown', { key: 'PageUp' })
    expect(scroller.scrollLeft).toBe(0)
    await wrapper.trigger('keydown', { key: 'a' })
    expect(scroller.scrollLeft).toBe(0)
  })

  it('runs down the side for vertical tracks and mirrors reversed ones', async () => {
    const ui = useUiStore()
    ui.trackOrientation = 'ttb'
    const scroller = fakeGrid(64, true)
    const wrapper = mountMinimap(scroller, true)
    await nextTick()
    expect(wrapper.classes()).toContain('vertical')
    expect(wrapper.attributes('aria-orientation')).toBe('vertical')
    await pointer(wrapper, 'pointerdown', { clientY: 480 })
    expect(scroller.scrollTop).toBe(380)
    const viewport = wrapper.get('[data-testid="minimap-viewport"]').element as HTMLElement
    expect(viewport.style.top).toBe('59.375%')
    await pointer(wrapper, 'pointerup')

    // Bottom to top: the strip is mirrored and scrolling later in the song scrolls up.
    ui.trackOrientation = 'btt'
    await nextTick()
    expect(viewport.style.bottom).not.toBe('')
    const before = scroller.scrollTop
    await wrapper.trigger('keydown', { key: 'ArrowUp' })
    expect(scroller.scrollTop).toBeLessThan(before)
  })

  it('draws the sections, the loop and every track\'s gates', async () => {
    const store = useSongStore()
    store.addSection({ bars: 1 })
    const section = store.song.sections[0]!
    store.setStep(section.id, store.song.channels[0]!.id, 3, true)
    store.setStep(section.id, store.song.channels[1]!.id, 7, true)
    store.updateChannel(store.song.channels[1]!.id, { muted: true })
    store.setLoopRange(1, 2)
    const context = {
      setTransform: vi.fn(),
      fillRect: vi.fn(),
      fillText: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      rect: vi.fn(),
      clip: vi.fn(),
      fillStyle: '',
      font: '',
      textBaseline: '',
    }
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as never)
    const wrapper = mountMinimap(fakeGrid(80))
    window.dispatchEvent(new Event('resize'))
    await nextTick()
    expect(context.fillText).toHaveBeenCalledWith('A', 4, expect.any(Number))
    // The gate on step 3 of 80, on a strip 640px long: 8px wide from 24px.
    expect(context.fillRect).toHaveBeenCalledWith(24, expect.any(Number), 8, expect.any(Number))

    // An edit redraws; so does turning the tracks, which lays the strip out the other way.
    context.fillRect.mockClear()
    store.setStep(section.id, store.song.channels[2]!.id, 10, true)
    await nextTick()
    expect(context.fillRect).toHaveBeenCalledWith(80, expect.any(Number), 8, expect.any(Number))
    context.fillText.mockClear()
    useUiStore().trackOrientation = 'rtl'
    await nextTick()
    expect(context.fillRect).toHaveBeenCalledWith(640 - 88, expect.any(Number), 8, expect.any(Number))
    useUiStore().trackOrientation = 'btt'
    wrapper.element.getBoundingClientRect = () => rect(0, 0, 37, 640)
    window.dispatchEvent(new Event('resize'))
    context.fillText.mockClear()
    await nextTick()
    expect(context.fillText).not.toHaveBeenCalled()
    wrapper.unmount()
    getContext.mockRestore()
  })
})
