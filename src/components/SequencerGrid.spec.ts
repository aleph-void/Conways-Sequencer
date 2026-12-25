import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useEditorStore } from '../stores/editor'
import { useSongStore } from '../stores/song'
import { useTransportStore } from '../stores/transport'
import { useUiStore } from '../stores/ui'
import SequencerGrid from './SequencerGrid.vue'

// jsdom 30 ships a real PointerEvent whose inherited MouseEvent fields
// (button, buttons, shiftKey, ...) are getter-only. Vue Test Utils' `trigger`
// passes the options to the constructor and then re-assigns them onto the
// event, which throws on those fields, so pointer events are dispatched here.
async function pointer(target: { element: Element }, type: string, init: PointerEventInit = {}) {
  const bubbles = !type.endsWith('enter') && !type.endsWith('leave')
  target.element.dispatchEvent(new PointerEvent(type, { bubbles, cancelable: bubbles, ...init }))
  await nextTick()
}

// Every grid listens for keys on the window: one left mounted by an earlier test would answer
// the next test's shortcuts with its own song.
enableAutoUnmount(afterEach)

describe('SequencerGrid', () => {
  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
  })

  it('renders one row per channel and one cell per step per section', () => {
    const store = useSongStore()
    store.addSection({ bars: 1 })
    const wrapper = mount(SequencerGrid)
    expect(wrapper.findAll('.channel-row')).toHaveLength(8)
    expect(wrapper.findAll('[data-testid="channel-row-0"] .cell')).toHaveLength(64 + 16)
    expect(wrapper.findAll('.bar-label')).toHaveLength(5)
    expect(wrapper.get('[data-testid="grid-section-0"]').text()).toContain('120 BPM')
    expect(wrapper.get('[data-testid="channel-count"]').text()).toContain('8 / 62')
  })

  it('dims rows that are muted, or silenced by another channel\'s solo', async () => {
    const store = useSongStore()
    const wrapper = mount(SequencerGrid)
    const row = (i: number) => wrapper.get(`[data-testid="channel-row-${i}"]`)
    expect(row(0).classes()).not.toContain('is-muted')

    store.updateChannel(store.song.channels[2]!.id, { solo: true })
    await wrapper.vm.$nextTick()
    expect(row(0).classes()).toContain('is-muted')
    expect(row(1).classes()).toContain('is-muted')
    expect(row(2).classes()).not.toContain('is-muted')

    store.updateChannel(store.song.channels[2]!.id, { solo: false })
    await wrapper.vm.$nextTick()
    expect(row(0).classes()).not.toContain('is-muted')
  })

  it('gives each channel row its own track hue', () => {
    const store = useSongStore()
    for (let i = 0; i < 5; i++) store.addChannel()
    const wrapper = mount(SequencerGrid)
    const rows = wrapper.findAll('.channel-row')
    expect(rows).toHaveLength(13)
    const hue = (i: number) => (rows[i]!.element as HTMLElement).style.getPropertyValue('--track-hue')
    const hues = rows.map((_, i) => hue(i))
    hues.forEach((h) => expect(h).toMatch(/^\d+$/))
    // Twelve distinct hues before the palette wraps; neighbours never share one.
    expect(new Set(hues.slice(0, 12)).size).toBe(12)
    expect(hue(12)).toBe(hue(0))
    for (let i = 1; i < rows.length; i++) expect(hue(i)).not.toBe(hue(i - 1))
    expect(wrapper.findAll('[data-testid="channel-swatch"]')).toHaveLength(13)
  })

  it('toggles a cell on pointerdown and paints on pointerenter', async () => {
    const store = useSongStore()
    const wrapper = mount(SequencerGrid, { attachTo: document.body })
    const section = store.song.sections[0]!
    const channel = store.song.channels[0]!

    const c0 = wrapper.get('[data-testid="cell-0-0-0"]')
    await pointer(c0, 'pointerdown', { button: 0, buttons: 1 })
    expect(section.steps[channel.id]).toEqual([0])
    expect(c0.classes()).toContain('on')
    expect(c0.attributes('aria-checked')).toBe('true')

    await pointer(wrapper.get('[data-testid="cell-0-0-1"]'), 'pointerenter', { buttons: 1 })
    await pointer(wrapper.get('[data-testid="cell-0-0-2"]'), 'pointerenter', { buttons: 1 })
    expect(section.steps[channel.id]).toEqual([0, 1, 2])

    // Releasing the pointer ends the stroke; hovering no longer paints.
    window.dispatchEvent(new Event('pointerup'))
    await pointer(wrapper.get('[data-testid="cell-0-0-3"]'), 'pointerenter', { buttons: 1 })
    expect(section.steps[channel.id]).toEqual([0, 1, 2])

    // Starting on an "on" cell erases.
    await pointer(wrapper.get('[data-testid="cell-0-0-1"]'), 'pointerdown', { button: 0, buttons: 1 })
    await pointer(wrapper.get('[data-testid="cell-0-0-2"]'), 'pointerenter', { buttons: 1 })
    expect(section.steps[channel.id]).toEqual([0])

    // Right button does nothing; hovering without a pressed button does nothing.
    await pointer(wrapper.get('[data-testid="cell-0-0-5"]'), 'pointerdown', { button: 2, buttons: 2 })
    await pointer(wrapper.get('[data-testid="cell-0-0-6"]'), 'pointerenter', { buttons: 0 })
    expect(section.steps[channel.id]).toEqual([0])
    wrapper.unmount()
  })

  it('toggles on a finger tap and leaves a touch drag to the browser', async () => {
    const store = useSongStore()
    const wrapper = mount(SequencerGrid, { attachTo: document.body })
    const section = store.song.sections[0]!
    const channel = store.song.channels[0]!
    const cell = (step: number) => wrapper.get(`[data-testid="cell-0-0-${step}"]`)

    // A touch pointerdown draws nothing: the browser may still turn it into a scroll.
    await pointer(cell(0), 'pointerdown', { button: 0, buttons: 1, pointerType: 'touch' })
    expect(section.steps[channel.id]).toBeUndefined()
    // Neither does moving the finger across cells.
    await pointer(cell(1), 'pointerenter', { buttons: 1, pointerType: 'touch' })
    expect(section.steps[channel.id]).toBeUndefined()
    // The tap's click is what toggles.
    await cell(0).trigger('click')
    expect(section.steps[channel.id]).toEqual([0])
    await cell(0).trigger('click')
    expect(section.steps[channel.id]).toBeUndefined()

    // A mouse paints on pointerdown and its click must not toggle the cell back.
    await pointer(cell(3), 'pointerdown', { button: 0, buttons: 1, pointerType: 'mouse' })
    await cell(3).trigger('click')
    expect(section.steps[channel.id]).toEqual([3])
    window.dispatchEvent(new Event('pointerup'))
    wrapper.unmount()
  })

  it('ties consecutive on-steps into one continuous bar', async () => {
    const store = useSongStore()
    store.addSection({ bars: 1 })
    const wrapper = mount(SequencerGrid)
    const channel = store.song.channels[0]!
    const first = store.song.sections[0]!
    const second = store.song.sections[1]!
    for (const step of [2, 3, 4, 63]) store.setStep(first.id, channel.id, step, true)
    store.setStep(second.id, channel.id, 0, true)
    await wrapper.vm.$nextTick()

    const classes = (section: number, step: number) =>
      wrapper.get(`[data-testid="cell-0-${section}-${step}"]`).classes()
    // Run start: joined to the right only.
    expect(classes(0, 2)).toContain('tie-next')
    expect(classes(0, 2)).not.toContain('tie-prev')
    // Middle: joined on both sides.
    expect(classes(0, 3)).toContain('tie-prev')
    expect(classes(0, 3)).toContain('tie-next')
    // Run end: joined to the left only.
    expect(classes(0, 4)).toContain('tie-prev')
    expect(classes(0, 4)).not.toContain('tie-next')
    // Off cells and single on-steps carry no ties.
    expect(classes(0, 5)).not.toContain('tie-prev')
    expect(classes(0, 1)).not.toContain('tie-next')
    // Gates do not tie across a section boundary: each section is its own gate.
    expect(classes(0, 63)).not.toContain('tie-next')
    expect(classes(1, 0)).not.toContain('tie-prev')
  })

  it('toggles with the keyboard', async () => {
    const store = useSongStore()
    const wrapper = mount(SequencerGrid)
    const channel = store.song.channels[1]!
    await wrapper.get('[data-testid="cell-1-0-4"]').trigger('keydown.enter')
    expect(store.song.sections[0]!.steps[channel.id]).toEqual([4])
    await wrapper.get('[data-testid="cell-1-0-4"]').trigger('keydown.space')
    expect(store.song.sections[0]!.steps[channel.id]).toBeUndefined()
  })

  it('adds channels until the module limit', async () => {
    const store = useSongStore()
    const wrapper = mount(SequencerGrid)
    await wrapper.get('[data-testid="add-channel"]').trigger('click')
    expect(store.song.channels).toHaveLength(9)
    while (store.canAddChannel) store.addChannel()
    await wrapper.vm.$nextTick()
    expect(wrapper.get('[data-testid="add-channel"]').attributes('disabled')).toBeDefined()
    expect(wrapper.findAll('.channel-row')).toHaveLength(62)
  })

  it('highlights the playhead column while playing', async () => {
    const transport = useTransportStore()
    const wrapper = mount(SequencerGrid)
    expect(wrapper.findAll('.cell.playhead')).toHaveLength(0)
    transport.play()
    await wrapper.vm.$nextTick()
    expect(wrapper.findAll('.cell.playhead')).toHaveLength(8)
    expect(wrapper.get('[data-testid="cell-0-0-0"]').classes()).toContain('playhead')
    transport.stop()
    await wrapper.vm.$nextTick()
    expect(wrapper.findAll('.cell.playhead')).toHaveLength(0)
  })

  it('shows empty states', () => {
    const store = useSongStore()
    store.removeSection(store.song.sections[0]!.id)
    const wrapper = mount(SequencerGrid)
    expect(wrapper.text()).toContain('Add a section')
    store.addSection()
    for (const c of [...store.song.channels]) store.removeChannel(c.id)
    const again = mount(SequencerGrid)
    expect(again.text()).toContain('Add a channel')
  })

  describe('undo and redo', () => {
    const cell = (wrapper: ReturnType<typeof mount>, c: number, s: number) =>
      wrapper.get(`[data-testid="cell-${c}-0-${s}"]`)
    const key = (init: KeyboardEventInit, target: EventTarget = window) => {
      const event = new KeyboardEvent('keydown', { ...init, cancelable: true, bubbles: true })
      target.dispatchEvent(event)
      return event
    }

    it('undoes a paint drag as one step with Ctrl+Z and redoes it with Ctrl+Shift+Z or Ctrl+Y', async () => {
      const store = useSongStore()
      const id = store.song.channels[0]!.id
      const wrapper = mount(SequencerGrid, { attachTo: document.body })
      const undo = wrapper.get('[data-testid="undo"]')
      const redo = wrapper.get('[data-testid="redo"]')
      expect(undo.attributes('disabled')).toBeDefined()

      await pointer(cell(wrapper, 0, 1), 'pointerdown', { button: 0, buttons: 1 })
      await pointer(cell(wrapper, 0, 2), 'pointerenter', { buttons: 1 })
      await pointer(cell(wrapper, 0, 3), 'pointerenter', { buttons: 1 })
      window.dispatchEvent(new Event('pointerup'))
      await pointer(cell(wrapper, 0, 8), 'pointerdown', { button: 0, buttons: 1, altKey: true })
      window.dispatchEvent(new Event('pointerup'))
      await nextTick()
      expect(store.song.sections[0]!.steps[id]).toEqual([1, 2, 3, 8])
      expect(undo.attributes('disabled')).toBeUndefined()

      expect(key({ key: 'z', ctrlKey: true }).defaultPrevented).toBe(true)
      expect(store.song.sections[0]!.steps[id]).toEqual([1, 2, 3])
      key({ key: 'z', metaKey: true })
      expect(store.song.sections[0]!.steps[id]).toBeUndefined()
      await nextTick()
      expect(undo.attributes('disabled')).toBeDefined()

      key({ key: 'Z', ctrlKey: true, shiftKey: true })
      expect(store.song.sections[0]!.steps[id]).toEqual([1, 2, 3])
      key({ key: 'y', ctrlKey: true })
      expect(store.song.sections[0]!.steps[id]).toEqual([1, 2, 3, 8])
      await nextTick()
      expect(redo.attributes('disabled')).toBeDefined()

      await undo.trigger('click')
      expect(store.song.sections[0]!.steps[id]).toEqual([1, 2, 3])
      await redo.trigger('click')
      expect(store.song.sections[0]!.steps[id]).toEqual([1, 2, 3, 8])
      wrapper.unmount()
    })

    it('leaves Ctrl+Z to a text field', () => {
      const store = useSongStore()
      store.updateSettings({ velocity: 50 })
      const wrapper = mount(SequencerGrid, { attachTo: document.body })
      const input = document.createElement('input')
      document.body.appendChild(input)
      expect(key({ key: 'z', ctrlKey: true }, input).defaultPrevented).toBe(false)
      expect(store.song.settings.velocity).toBe(50)
      input.remove()
      wrapper.unmount()
    })

    it('undoes from a menu or a checkbox, which have no undo of their own', () => {
      const store = useSongStore()
      const wrapper = mount(SequencerGrid, { attachTo: document.body })
      const checkbox = document.createElement('input')
      checkbox.type = 'checkbox'
      const before = store.song.settings.velocity
      for (const field of [checkbox, document.createElement('select')]) {
        store.updateSettings({ velocity: 50 })
        document.body.appendChild(field)
        expect(key({ key: 'z', ctrlKey: true }, field).defaultPrevented).toBe(true)
        expect(store.song.settings.velocity).toBe(before)
        field.remove()
      }
      wrapper.unmount()
    })

    it.each(['cell-0-0-1', 'loop-bar-0'])('takes focus off a text field when %s is pressed', async (id) => {
      const wrapper = mount(SequencerGrid, { attachTo: document.body })
      const input = document.createElement('input')
      document.body.appendChild(input)
      input.focus()
      await pointer(wrapper.get(`[data-testid="${id}"]`), 'pointerdown', { button: 0, buttons: 1 })
      expect(document.activeElement).not.toBe(input)
      window.dispatchEvent(new Event('pointerup'))
      input.remove()
      wrapper.unmount()
    })
  })

  describe('full screen', () => {
    it('hides the control where the browser has no Fullscreen API', () => {
      const wrapper = mount(SequencerGrid)
      expect(wrapper.find('[data-testid="grid-fullscreen"]').exists()).toBe(false)
    })

    it('shows the editor panel full screen, with a play button, and leaves again', async () => {
      const transport = useTransportStore()
      const setElement = (el: Element | null) => {
        Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: el })
        document.dispatchEvent(new Event('fullscreenchange'))
      }
      document.documentElement.requestFullscreen = vi.fn(async () => {})
      const exit = vi.fn(async () => setElement(null))
      document.exitFullscreen = exit
      const wrapper = mount(SequencerGrid, { attachTo: document.body })
      const panel = wrapper.get('[data-testid="grid-panel"]').element as HTMLElement
      const request = vi.fn(async () => setElement(panel))
      panel.requestFullscreen = request
      const button = wrapper.get('[data-testid="grid-fullscreen"]')
      expect(button.text()).toContain('Full screen')
      expect(wrapper.find('[data-testid="grid-play"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="minimap"]').exists()).toBe(false)

      // The whole page being full screen is not the editor being full screen.
      setElement(document.documentElement)
      await nextTick()
      expect(button.attributes('aria-pressed')).toBe('false')
      setElement(null)

      await button.trigger('click')
      await flushPromises()
      expect(request).toHaveBeenCalledTimes(1)
      expect(button.attributes('aria-pressed')).toBe('true')
      expect(button.text()).toContain('Exit full screen')
      // The overview of the whole song comes with it.
      expect(wrapper.find('[data-testid="minimap"]').exists()).toBe(true)

      const resume = vi.spyOn(transport, 'resume').mockImplementation(() => {})
      await wrapper.get('[data-testid="grid-play"]').trigger('click')
      expect(resume).toHaveBeenCalledTimes(1)

      await button.trigger('click')
      await flushPromises()
      expect(exit).toHaveBeenCalledTimes(1)
      expect(button.attributes('aria-pressed')).toBe('false')
      expect(wrapper.find('[data-testid="minimap"]').exists()).toBe(false)
      wrapper.unmount()
      delete (document.documentElement as Partial<HTMLElement>).requestFullscreen
      delete (document as Partial<Document>).exitFullscreen
      Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: null })
    })
  })

  describe('filling a row', () => {
    const cell = (wrapper: ReturnType<typeof mount>, c: number, s: number, section = 0) =>
      wrapper.get(`[data-testid="cell-${c}-${section}-${s}"]`)

    it('fills back to the nearest gate with Ctrl+click and forward with Alt+click', async () => {
      const store = useSongStore()
      const id = store.song.channels[0]!.id
      const section = store.song.sections[0]!
      store.setStep(section.id, id, 2, true)
      store.setStep(section.id, id, 12, true)
      const wrapper = mount(SequencerGrid, { attachTo: document.body })

      await pointer(cell(wrapper, 0, 6), 'pointerdown', { button: 0, buttons: 1, ctrlKey: true })
      expect(section.steps[id]).toEqual([2, 3, 4, 5, 6, 12])
      // The press does not start a paint drag.
      await pointer(cell(wrapper, 0, 8), 'pointerenter', { buttons: 1 })
      expect(section.steps[id]).toEqual([2, 3, 4, 5, 6, 12])
      window.dispatchEvent(new Event('pointerup'))

      await pointer(cell(wrapper, 0, 9), 'pointerdown', { button: 0, buttons: 1, altKey: true })
      expect(section.steps[id]).toEqual([2, 3, 4, 5, 6, 9, 10, 11, 12])
      window.dispatchEvent(new Event('pointerup'))

      // With no gate on that side only the cell itself is turned on; other rows are untouched.
      await pointer(cell(wrapper, 0, 0), 'pointerdown', { button: 0, buttons: 1, ctrlKey: true })
      await pointer(cell(wrapper, 0, 14), 'pointerdown', { button: 0, buttons: 1, altKey: true })
      expect(section.steps[id]).toEqual([0, 2, 3, 4, 5, 6, 9, 10, 11, 12, 14])
      expect(Object.keys(section.steps)).toEqual([id])
      wrapper.unmount()
    })

    it('clears the run back with Ctrl+click and forward with Alt+click on a cell that is on', async () => {
      const store = useSongStore()
      store.addSection({ bars: 1 })
      const id = store.song.channels[0]!.id
      const [first, second] = store.song.sections
      const last = store.timeline[0]!.stepCount - 1
      for (const step of [1, 3, 4, 5, 6, 7, 9]) store.setStep(first!.id, id, step, true)
      store.setDivision(first!.id, id, 4, 3)
      const wrapper = mount(SequencerGrid, { attachTo: document.body })

      // From the middle of the run back to the empty cell before it; the rest of the run stays.
      await pointer(cell(wrapper, 0, 5), 'pointerdown', { button: 0, buttons: 1, ctrlKey: true })
      expect(first!.steps[id]).toEqual([1, 6, 7, 9])
      expect(first!.divisions[id]?.[4]).toBeUndefined()
      window.dispatchEvent(new Event('pointerup'))
      await pointer(cell(wrapper, 0, 6), 'pointerdown', { button: 0, buttons: 1, altKey: true })
      expect(first!.steps[id]).toEqual([1, 9])
      window.dispatchEvent(new Event('pointerup'))

      // A run that crosses a section boundary is cleared across it; the last gate removes the row.
      store.setStep(first!.id, id, 1, false)
      store.setStep(first!.id, id, 9, false)
      store.setStep(first!.id, id, last, true)
      store.setStep(second!.id, id, 0, true)
      store.setStep(second!.id, id, 1, true)
      await cell(wrapper, 0, 1, 1).trigger('keydown.enter', { ctrlKey: true })
      expect(first!.steps[id]).toBeUndefined()
      expect(second!.steps[id]).toBeUndefined()
      wrapper.unmount()
    })

    it('fills across sections and from the keyboard, and Ctrl+click opens no menu', async () => {
      const store = useSongStore()
      store.addSection({ bars: 1 })
      const id = store.song.channels[1]!.id
      const [first, second] = store.song.sections
      const last = store.timeline[0]!.stepCount - 1
      store.setStep(first!.id, id, last - 1, true)
      const wrapper = mount(SequencerGrid, { attachTo: document.body })

      await cell(wrapper, 1, 2, 1).trigger('keydown.enter', { ctrlKey: true })
      expect(first!.steps[id]).toEqual([last - 1, last])
      expect(second!.steps[id]).toEqual([0, 1, 2])
      await cell(wrapper, 1, last - 3).trigger('keydown.space', { altKey: true })
      expect(first!.steps[id]).toEqual([last - 3, last - 2, last - 1, last])

      await cell(wrapper, 1, 5, 1).trigger('contextmenu', { ctrlKey: true, button: 0 })
      expect(wrapper.find('[role="menu"]').exists()).toBe(false)
      wrapper.unmount()
    })
  })

  describe('selection and clipboard', () => {
    const cell = (wrapper: ReturnType<typeof mount>, c: number, s: number, section = 0) =>
      wrapper.get(`[data-testid="cell-${c}-${section}-${s}"]`)
    const selected = (wrapper: ReturnType<typeof mount>) =>
      wrapper.findAll('.cell.selected').map((c) => c.attributes('data-testid'))
    const key = (init: KeyboardEventInit) => {
      const event = new KeyboardEvent('keydown', { ...init, cancelable: true })
      window.dispatchEvent(event)
      return event
    }

    it('selects a block with Shift+drag across tracks without painting', async () => {
      const store = useSongStore()
      const editor = useEditorStore()
      const wrapper = mount(SequencerGrid, { attachTo: document.body })
      expect(wrapper.find('[data-testid="selection"]').exists()).toBe(false)

      await pointer(cell(wrapper, 1, 2), 'pointerdown', { button: 0, buttons: 1, shiftKey: true })
      expect(store.song.sections[0]!.steps).toEqual({})
      expect(editor.selection).toEqual({ channelStart: 1, channelEnd: 2, stepStart: 2, stepEnd: 3 })
      expect(selected(wrapper)).toEqual(['cell-1-0-2'])
      expect(wrapper.get('[data-testid="selection-size"]').text()).toBe('1 track × 1 step selected')

      await pointer(cell(wrapper, 2, 4), 'pointerenter', { buttons: 1 })
      expect(editor.selection).toEqual({ channelStart: 1, channelEnd: 3, stepStart: 2, stepEnd: 5 })
      expect(selected(wrapper)).toEqual(['cell-1-0-2', 'cell-1-0-3', 'cell-1-0-4', 'cell-2-0-2', 'cell-2-0-3', 'cell-2-0-4'])
      expect(wrapper.get('[data-testid="selection-size"]').text()).toBe('2 tracks × 3 steps selected')
      // Dragging back past the anchor flips the rectangle around it.
      await pointer(cell(wrapper, 0, 0), 'pointerenter', { buttons: 1 })
      expect(editor.selection).toEqual({ channelStart: 0, channelEnd: 2, stepStart: 0, stepEnd: 3 })
      expect(store.song.sections[0]!.steps).toEqual({})

      // Releasing the pointer ends the drag; hovering no longer stretches it.
      window.dispatchEvent(new Event('pointerup'))
      await pointer(cell(wrapper, 5, 9), 'pointerenter', { buttons: 1 })
      expect(editor.selection).toEqual({ channelStart: 0, channelEnd: 2, stepStart: 0, stepEnd: 3 })

      // A plain press paints as before and leaves the selection alone; the ✕ clears it.
      await pointer(cell(wrapper, 5, 9), 'pointerdown', { button: 0, buttons: 1 })
      expect(store.song.sections[0]!.steps[store.song.channels[5]!.id]).toEqual([9])
      expect(editor.selection).not.toBeNull()
      window.dispatchEvent(new Event('pointerup'))
      await wrapper.get('[data-testid="clear-selection"]').trigger('click')
      expect(editor.selection).toBeNull()
      expect(wrapper.find('[data-testid="selection"]').exists()).toBe(false)
      wrapper.unmount()
    })

    it('selects and stretches with Shift+Enter or Shift+Space on a cell', async () => {
      const store = useSongStore()
      const editor = useEditorStore()
      const wrapper = mount(SequencerGrid)
      await cell(wrapper, 3, 8).trigger('keydown.enter', { shiftKey: true })
      expect(editor.selection).toEqual({ channelStart: 3, channelEnd: 4, stepStart: 8, stepEnd: 9 })
      await cell(wrapper, 4, 11).trigger('keydown.space', { shiftKey: true })
      expect(editor.selection).toEqual({ channelStart: 3, channelEnd: 5, stepStart: 8, stepEnd: 12 })
      expect(store.song.sections[0]!.steps).toEqual({})
      // Without Shift the keys still toggle the cell.
      await cell(wrapper, 4, 11).trigger('keydown.enter')
      expect(store.song.sections[0]!.steps[store.song.channels[4]!.id]).toEqual([11])
      wrapper.unmount()
    })

    it('copies, cuts, deletes and pastes at the cursor with the buttons', async () => {
      const store = useSongStore()
      const transport = useTransportStore()
      const editor = useEditorStore()
      const wrapper = mount(SequencerGrid, { attachTo: document.body })
      const steps = (c: number) => store.song.sections[0]!.steps[store.song.channels[c]!.id] ?? []
      store.setStep(store.song.sections[0]!.id, store.song.channels[0]!.id, 1, true)
      store.setStep(store.song.sections[0]!.id, store.song.channels[1]!.id, 0, true)
      editor.selectCell({ channel: 0, step: 0 })
      editor.extendTo({ channel: 1, step: 1 })
      await wrapper.vm.$nextTick()
      expect(wrapper.find('[data-testid="paste"]').exists()).toBe(false)

      await wrapper.get('[data-testid="copy"]').trigger('click')
      expect(editor.clipboard).toEqual({ channels: 2, steps: 2, rows: [[1], [0]], divisions: [{}, {}] })
      const paste = wrapper.get('[data-testid="paste"]')
      expect(paste.attributes('title')).toContain('(2 × 2) at the cursor: A bar 1 step 1 (Ctrl+V)')

      transport.seekToStep(20)
      await wrapper.vm.$nextTick()
      expect(wrapper.get('[data-testid="paste"]').attributes('title')).toContain('at the cursor: A bar 2 step 5')
      await wrapper.get('[data-testid="paste"]').trigger('click')
      expect(steps(0)).toEqual([1, 21])
      expect(steps(1)).toEqual([0, 20])
      expect(selected(wrapper)).toEqual(['cell-0-0-20', 'cell-0-0-21', 'cell-1-0-20', 'cell-1-0-21'])

      await wrapper.get('[data-testid="delete-selection"]').trigger('click')
      expect(steps(0)).toEqual([1])
      expect(steps(1)).toEqual([0])
      expect(editor.selection).toEqual({ channelStart: 0, channelEnd: 2, stepStart: 20, stepEnd: 22 })

      editor.selectCell({ channel: 1, step: 0 })
      await wrapper.vm.$nextTick()
      await wrapper.get('[data-testid="cut"]').trigger('click')
      expect(editor.clipboard).toEqual({ channels: 1, steps: 1, rows: [[0]], divisions: [{}] })
      expect(steps(1)).toEqual([])
      wrapper.unmount()
    })

    it('copies, cuts, deletes and inserts the bars between the loop points with the buttons', async () => {
      const store = useSongStore()
      const transport = useTransportStore()
      const editor = useEditorStore()
      const wrapper = mount(SequencerGrid, { attachTo: document.body })
      const steps = (c: number) => store.song.sections[0]!.steps[store.song.channels[c]!.id] ?? []
      store.setStep(store.song.sections[0]!.id, store.song.channels[0]!.id, 17, true)
      store.setStep(store.song.sections[0]!.id, store.song.channels[1]!.id, 40, true)
      expect(wrapper.find('[data-testid="bar-selection"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="paste-bars"]').exists()).toBe(false)

      // Dragging across the loop strip selects the bars.
      await pointer(wrapper.get('[data-testid="loop-bar-1"]'), 'pointerdown', { button: 0, buttons: 1 })
      await pointer(wrapper.get('[data-testid="loop-bar-2"]'), 'pointerenter', { buttons: 1 })
      window.dispatchEvent(new Event('pointerup'))
      await wrapper.vm.$nextTick()
      expect(wrapper.get('[data-testid="bar-selection-size"]').text()).toBe('2 bars selected')

      await wrapper.get('[data-testid="copy-bars"]').trigger('click')
      expect(editor.barClipboard?.bars).toHaveLength(2)
      const paste = wrapper.get('[data-testid="paste-bars"]')
      expect(paste.attributes('title')).toContain('2 cut or copied bars in front of the bar the cursor is in: A bar 2 (Ctrl+Shift+V)')

      // The cursor sits at the loop start, bar 2: the copy goes in front of it.
      await paste.trigger('click')
      expect(store.song.sections[0]!.bars).toBe(6)
      expect(steps(0)).toEqual([17, 49])
      expect(steps(1)).toEqual([40, 72])
      expect(wrapper.findAll('.bar-label')).toHaveLength(6)
      expect(store.song.settings.loopRange).toEqual({ start: 1, end: 3 })

      transport.seekToStep(5 * 16)
      await wrapper.vm.$nextTick()
      expect(wrapper.get('[data-testid="paste-bars"]').attributes('title')).toContain('cursor is in: A bar 6')

      // Delete takes the selected bars out; the ones after them move up and the points go.
      await wrapper.get('[data-testid="delete-bars"]').trigger('click')
      expect(store.song.sections[0]!.bars).toBe(4)
      expect(steps(0)).toEqual([17])
      expect(steps(1)).toEqual([40])
      expect(store.song.settings.loopRange).toBeNull()
      expect(wrapper.find('[data-testid="bar-selection"]').exists()).toBe(false)

      store.setLoopBar(1)
      await wrapper.vm.$nextTick()
      expect(wrapper.get('[data-testid="bar-selection-size"]').text()).toBe('1 bar selected')
      await wrapper.get('[data-testid="cut-bars"]').trigger('click')
      expect(editor.barClipboard?.bars).toHaveLength(1)
      expect(editor.barClipboard?.bars[0]?.rows[0]).toEqual([1])
      expect(store.song.sections[0]!.bars).toBe(3)
      expect(steps(0)).toEqual([])
      expect(steps(1)).toEqual([24])
      wrapper.unmount()
    })

    it('answers Ctrl+Shift+C, Ctrl+Shift+X, Ctrl+Shift+V and Shift+Delete for the bars', async () => {
      const store = useSongStore()
      const editor = useEditorStore()
      const wrapper = mount(SequencerGrid, { attachTo: document.body })
      store.setStep(store.song.sections[0]!.id, store.song.channels[0]!.id, 16, true)
      // Nothing selected: the keys are left to the browser.
      expect(key({ key: 'C', ctrlKey: true, shiftKey: true }).defaultPrevented).toBe(false)
      expect(key({ key: 'Delete', shiftKey: true }).defaultPrevented).toBe(false)

      store.setLoopRange(1, 2)
      await wrapper.vm.$nextTick()
      expect(key({ key: 'C', ctrlKey: true, shiftKey: true }).defaultPrevented).toBe(true)
      expect(editor.barClipboard?.bars[0]?.rows[0]).toEqual([0])
      expect(store.song.sections[0]!.bars).toBe(4)
      // Plain Delete is for the block, not the bars.
      expect(key({ key: 'Delete' }).defaultPrevented).toBe(false)
      expect(store.song.sections[0]!.bars).toBe(4)
      expect(key({ key: 'Delete', shiftKey: true }).defaultPrevented).toBe(true)
      expect(store.song.sections[0]!.bars).toBe(3)
      expect(store.song.settings.loopRange).toBeNull()

      // With the points gone the cursor goes back to the start: Cmd+Shift+V puts the bar in front of bar 1.
      await wrapper.vm.$nextTick()
      expect(key({ key: 'v', metaKey: true, shiftKey: true }).defaultPrevented).toBe(true)
      expect(store.song.sections[0]!.bars).toBe(4)
      expect(store.song.sections[0]!.steps[store.song.channels[0]!.id]).toEqual([0])
      expect(store.song.settings.loopRange).toEqual({ start: 0, end: 1 })
      await wrapper.vm.$nextTick()
      expect(key({ key: 'X', ctrlKey: true, shiftKey: true }).defaultPrevented).toBe(true)
      expect(store.song.sections[0]!.bars).toBe(3)
      expect(store.song.sections[0]!.steps).toEqual({})

      // Shortcuts are left to text fields.
      const input = document.createElement('input')
      document.body.append(input)
      store.setLoopBar(0)
      await wrapper.vm.$nextTick()
      const inField = new KeyboardEvent('keydown', { key: 'Delete', shiftKey: true, cancelable: true, bubbles: true })
      input.dispatchEvent(inField)
      expect(inField.defaultPrevented).toBe(false)
      expect(store.song.sections[0]!.bars).toBe(3)
      input.remove()
      wrapper.unmount()
    })

    it('answers Ctrl+C, Ctrl+X, Ctrl+V and Delete outside text fields', async () => {
      const store = useSongStore()
      const transport = useTransportStore()
      const editor = useEditorStore()
      const wrapper = mount(SequencerGrid, { attachTo: document.body })
      const steps = (c: number) => store.song.sections[0]!.steps[store.song.channels[c]!.id] ?? []
      store.setStep(store.song.sections[0]!.id, store.song.channels[2]!.id, 3, true)

      // Nothing selected and nothing copied: the keys are left to the browser.
      expect(key({ key: 'c', ctrlKey: true }).defaultPrevented).toBe(false)
      expect(key({ key: 'v', ctrlKey: true }).defaultPrevented).toBe(false)
      expect(key({ key: 'Delete' }).defaultPrevented).toBe(false)

      editor.selectCell({ channel: 2, step: 3 })
      expect(key({ key: 'c', metaKey: true }).defaultPrevented).toBe(true)
      expect(editor.clipboard).toEqual({ channels: 1, steps: 1, rows: [[0]], divisions: [{}] })
      transport.seekToStep(10)
      expect(key({ key: 'V', ctrlKey: true }).defaultPrevented).toBe(true)
      expect(steps(2)).toEqual([3, 10])
      expect(key({ key: 'Backspace' }).defaultPrevented).toBe(true)
      expect(steps(2)).toEqual([3])
      editor.selectCell({ channel: 2, step: 3 })
      expect(key({ key: 'x', ctrlKey: true }).defaultPrevented).toBe(true)
      expect(steps(2)).toEqual([])
      expect(editor.clipboard).toEqual({ channels: 1, steps: 1, rows: [[0]], divisions: [{}] })

      // Other modifier combinations, and keys typed into an input, are not for the grid.
      expect(key({ key: 'v', ctrlKey: true, altKey: true }).defaultPrevented).toBe(false)
      expect(steps(2)).toEqual([])
      const input = document.createElement('input')
      document.body.appendChild(input)
      const typed = new KeyboardEvent('keydown', { key: 'v', ctrlKey: true, cancelable: true, bubbles: true })
      input.dispatchEvent(typed)
      expect(typed.defaultPrevented).toBe(false)
      expect(steps(2)).toEqual([])
      input.remove()

      // Unmounting drops the listener.
      wrapper.unmount()
      editor.selectCell({ channel: 2, step: 3 })
      expect(key({ key: 'c', ctrlKey: true }).defaultPrevented).toBe(false)
    })
  })

  describe('cursor placement', () => {
    /** Give a header a layout so a click lands on the step under the pointer. */
    function layOut(el: Element, rect: { left: number; top: number; width: number; height: number }) {
      Object.defineProperty(el, 'getBoundingClientRect', {
        configurable: true,
        value: () => ({ ...rect, right: rect.left + rect.width, bottom: rect.top + rect.height }),
      })
    }

    it('puts the cursor at the step clicked on a section header or a bar number', async () => {
      const store = useSongStore()
      const transport = useTransportStore()
      store.addSection({ bars: 2 })
      const wrapper = mount(SequencerGrid, { attachTo: document.body })
      const header = wrapper.get('[data-testid="grid-section-1"]')
      expect(header.attributes('role')).toBe('button')
      // Without a layout (jsdom), a click is the start of the header.
      await header.trigger('click')
      expect(transport.currentStep).toBe(64)
      expect(transport.paused).toBe(true)

      // Section 2 spans 32 steps over 640 px: a click 330 px in is its 17th step.
      layOut(header.element, { left: 100, top: 0, width: 640, height: 32 })
      await header.trigger('click', { clientX: 430, clientY: 10 })
      expect(transport.currentStep).toBe(64 + 16)
      // Clamped to the header's own steps when the pointer is past its edge.
      await header.trigger('click', { clientX: 2000, clientY: 10 })
      expect(transport.currentStep).toBe(64 + 31)

      const bar = wrapper.get('[data-testid="bar-label-5"]')
      expect(bar.attributes('aria-label')).toBe('Put the cursor at Section 2 bar 2')
      layOut(bar.element, { left: 50, top: 0, width: 160, height: 18 })
      await bar.trigger('click', { clientX: 95, clientY: 10 })
      expect(transport.currentStep).toBe(64 + 16 + 4)

      // Enter and Space put it at the start.
      await bar.trigger('keydown.space')
      expect(transport.currentStep).toBe(64 + 16)
      await header.trigger('keydown.enter')
      expect(transport.currentStep).toBe(64)
      await wrapper.get('[data-testid="grid-section-0"]').trigger('keydown.enter')
      expect(transport.currentStep).toBe(-1)
      expect(transport.paused).toBe(false)
      wrapper.unmount()
    })

    it('reads the pointer along the time axis of each orientation', async () => {
      const transport = useTransportStore()
      const ui = useUiStore()
      const wrapper = mount(SequencerGrid, { attachTo: document.body })
      const header = wrapper.get('[data-testid="grid-section-0"]')
      // 64 steps over 640 px (or 640 px tall when vertical): 10 px per step.
      layOut(header.element, { left: 100, top: 100, width: 640, height: 640 })

      await header.trigger('click', { clientX: 125, clientY: 725 })
      expect(transport.currentStep).toBe(2)
      ui.setTrackOrientation('rtl')
      await header.trigger('click', { clientX: 125, clientY: 725 })
      expect(transport.currentStep).toBe(61)
      ui.setTrackOrientation('ttb')
      await header.trigger('click', { clientX: 125, clientY: 725 })
      expect(transport.currentStep).toBe(62)
      ui.setTrackOrientation('btt')
      await header.trigger('click', { clientX: 125, clientY: 725 })
      expect(transport.currentStep).toBe(1)
      wrapper.unmount()
    })

    it('puts the cursor at the start of a header with Space', async () => {
      const store = useSongStore()
      const transport = useTransportStore()
      store.addSection({ bars: 2 })
      const wrapper = mount(SequencerGrid)
      await wrapper.get('[data-testid="grid-section-1"]').trigger('keydown', { key: ' ' })
      expect(transport.currentStep).toBe(64)
      await wrapper.get('[data-testid="bar-label-5"]').trigger('keydown', { key: ' ' })
      expect(transport.currentStep).toBe(80)
    })
  })

  describe('track orientation', () => {
    it('lays the tracks out left to right unless the editor preference says otherwise', async () => {
      const ui = useUiStore()
      const wrapper = mount(SequencerGrid)
      const grid = wrapper.get('[data-testid="grid"]')
      const header = () => wrapper.get('[data-testid="channel-header-1"]')
      expect(grid.attributes('data-orientation')).toBe('ltr')
      expect(grid.classes()).toEqual(expect.arrayContaining(['horizontal', 'orient-ltr']))
      // Channels are rows: their headers keep the one-line layout and the move buttons point up and down.
      expect(header().classes()).not.toContain('vertical')
      expect(header().get('[data-testid="channel-up"]').attributes('title')).toBe('Move up')

      ui.setTrackOrientation('rtl')
      await wrapper.vm.$nextTick()
      expect(grid.attributes('data-orientation')).toBe('rtl')
      expect(grid.classes()).toEqual(expect.arrayContaining(['horizontal', 'orient-rtl']))
      expect(grid.classes()).not.toContain('orient-ltr')
      expect(header().classes()).not.toContain('vertical')

      ui.setTrackOrientation('ttb')
      await wrapper.vm.$nextTick()
      expect(grid.attributes('data-orientation')).toBe('ttb')
      expect(grid.classes()).toEqual(expect.arrayContaining(['vertical', 'orient-ttb']))
      expect(grid.classes()).not.toContain('horizontal')
      // Channels are columns ordered left to right.
      expect(header().classes()).toContain('vertical')
      expect(header().get('[data-testid="channel-up"]').attributes('title')).toBe('Move left')
      expect(header().get('[data-testid="channel-down"]').attributes('title')).toBe('Move right')

      ui.setTrackOrientation('btt')
      await wrapper.vm.$nextTick()
      expect(grid.classes()).toEqual(expect.arrayContaining(['vertical', 'orient-btt']))
      expect(header().classes()).toContain('vertical')
      // The cells themselves are the same elements whichever way they run.
      expect(wrapper.findAll('[data-testid="channel-row-0"] .cell')).toHaveLength(64)
    })

    it('tells the section, bar and loop cells how many steps they span', () => {
      const store = useSongStore()
      store.addSection({ bars: 2 })
      const wrapper = mount(SequencerGrid)
      const span = (selector: string) =>
        (wrapper.get(selector).element as HTMLElement).style.getPropertyValue('--span')
      expect(span('[data-testid="grid-section-0"]')).toBe('64')
      expect(span('[data-testid="grid-section-1"]')).toBe('32')
      expect(span('[data-testid="loop-bar-0"]')).toBe('16')
      expect(span('[data-testid="loop-bar-5"]')).toBe('16')
      expect(wrapper.findAll('.bar-label').map((b) => (b.element as HTMLElement).style.getPropertyValue('--span'))).toEqual(
        Array(6).fill('16'),
      )
    })

    it('scrolls back to the start of the song when the orientation changes', async () => {
      const ui = useUiStore()
      const wrapper = mount(SequencerGrid, { attachTo: document.body })
      const el = wrapper.get('[data-testid="grid"]').element as HTMLElement
      // jsdom does no layout, so record the scroll positions being written instead.
      const writes: Array<[string, number]> = []
      Object.defineProperty(el, 'scrollLeft', { configurable: true, get: () => 0, set: (v: number) => writes.push(['left', v]) })
      Object.defineProperty(el, 'scrollTop', { configurable: true, get: () => 0, set: (v: number) => writes.push(['top', v]) })
      Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => 1234 })
      const scrollIntoView = vi.fn()
      el.scrollIntoView = scrollIntoView

      // Bottom to top: the start is at the bottom edge, so scroll all the way down, and
      // bring the page down to the foot of the grid, since vertical tracks run down the page.
      ui.setTrackOrientation('btt')
      await flushPromises()
      expect(writes).toEqual([
        ['left', 0],
        ['top', 1234],
      ])
      expect(scrollIntoView).toHaveBeenCalledTimes(1)
      expect(scrollIntoView).toHaveBeenCalledWith({ block: 'end' })

      // Right to left: 0 is the right edge of a right-to-left scroller, and the page stays put.
      writes.length = 0
      ui.setTrackOrientation('rtl')
      await flushPromises()
      expect(writes).toEqual([
        ['left', 0],
        ['top', 0],
      ])
      expect(scrollIntoView).toHaveBeenCalledTimes(1)
      wrapper.unmount()
    })
  })

  describe('loop strip', () => {
    const bar = (wrapper: ReturnType<typeof mount>, globalBar: number) =>
      wrapper.get(`[data-testid="loop-bar-${globalBar}"]`)

    it('renders one cell per bar across sections, lit between the loop points', async () => {
      const store = useSongStore()
      store.addSection({ bars: 2 })
      const wrapper = mount(SequencerGrid)
      expect(wrapper.findAll('.loop-cell')).toHaveLength(6)
      expect(wrapper.findAll('.loop-cell.in-loop')).toHaveLength(0)
      expect(wrapper.find('[data-testid="loop-clear"]').exists()).toBe(false)
      expect(wrapper.get('[data-testid="loop-strip"]').text()).toContain('click or drag a bar')

      store.setLoopRange(3, 5) // the last bar of A and the first of the new section
      await wrapper.vm.$nextTick()
      expect(wrapper.findAll('.loop-cell.in-loop').map((c) => c.attributes('data-testid'))).toEqual([
        'loop-bar-3',
        'loop-bar-4',
      ])
      expect(bar(wrapper, 3).classes()).toContain('loop-start')
      expect(bar(wrapper, 4).classes()).toContain('loop-end')
      expect(bar(wrapper, 3).classes()).not.toContain('loop-end')
      expect(bar(wrapper, 3).attributes('aria-pressed')).toBe('true')
      expect(bar(wrapper, 0).attributes('aria-pressed')).toBe('false')
      expect(bar(wrapper, 4).attributes('aria-label')).toContain('Section 2 bar 1')
      // The bar numbers inside the range pick up the accent too.
      expect(wrapper.findAll('.bar-label.in-loop')).toHaveLength(2)

      await wrapper.get('[data-testid="loop-clear"]').trigger('click')
      expect(store.song.settings.loopRange).toBeNull()
      expect(wrapper.findAll('.loop-cell.in-loop')).toHaveLength(0)
    })

    it('loops one bar on a click and a range on a drag', async () => {
      const store = useSongStore()
      const wrapper = mount(SequencerGrid, { attachTo: document.body })
      await pointer(bar(wrapper, 1), 'pointerdown', { button: 0, buttons: 1 })
      expect(store.song.settings.loopRange).toEqual({ start: 1, end: 2 })
      await pointer(bar(wrapper, 2), 'pointerenter', { buttons: 1 })
      await pointer(bar(wrapper, 3), 'pointerenter', { buttons: 1 })
      expect(store.song.settings.loopRange).toEqual({ start: 1, end: 4 })
      // Dragging back the other way shrinks the range, and past the anchor flips it.
      await pointer(bar(wrapper, 2), 'pointerenter', { buttons: 1 })
      expect(store.song.settings.loopRange).toEqual({ start: 1, end: 3 })
      await pointer(bar(wrapper, 0), 'pointerenter', { buttons: 1 })
      expect(store.song.settings.loopRange).toEqual({ start: 0, end: 2 })
      // Releasing the pointer ends the drag.
      window.dispatchEvent(new Event('pointerup'))
      await pointer(bar(wrapper, 3), 'pointerenter', { buttons: 1 })
      expect(store.song.settings.loopRange).toEqual({ start: 0, end: 2 })
      // The right button does nothing; a mouse click after its own pointerdown does not re-set the bar.
      await pointer(bar(wrapper, 3), 'pointerdown', { button: 2, buttons: 2 })
      await bar(wrapper, 3).trigger('click')
      expect(store.song.settings.loopRange).toEqual({ start: 0, end: 2 })
      wrapper.unmount()
    })

    it('extends the range with Shift', async () => {
      const store = useSongStore()
      const wrapper = mount(SequencerGrid, { attachTo: document.body })
      await pointer(bar(wrapper, 1), 'pointerdown', { button: 0, buttons: 1 })
      await pointer(bar(wrapper, 3), 'pointerdown', { button: 0, buttons: 1, shiftKey: true })
      expect(store.song.settings.loopRange).toEqual({ start: 1, end: 4 })
      // A Shift-drag keeps stretching from the far end of the range.
      await pointer(bar(wrapper, 2), 'pointerenter', { buttons: 1 })
      expect(store.song.settings.loopRange).toEqual({ start: 1, end: 3 })
      window.dispatchEvent(new Event('pointerup'))
      await pointer(bar(wrapper, 0), 'pointerdown', { button: 0, buttons: 1, shiftKey: true })
      expect(store.song.settings.loopRange).toEqual({ start: 0, end: 3 })
      // Shift-dragging the start edge moves that edge.
      await pointer(bar(wrapper, 1), 'pointerenter', { buttons: 1 })
      expect(store.song.settings.loopRange).toEqual({ start: 1, end: 3 })
      window.dispatchEvent(new Event('pointerup'))
      wrapper.unmount()
    })

    it('loops a bar on a finger tap and leaves a touch drag to the browser', async () => {
      const store = useSongStore()
      const wrapper = mount(SequencerGrid, { attachTo: document.body })
      await pointer(bar(wrapper, 2), 'pointerdown', { button: 0, buttons: 1, pointerType: 'touch' })
      expect(store.song.settings.loopRange).toBeNull()
      await pointer(bar(wrapper, 3), 'pointerenter', { buttons: 1, pointerType: 'touch' })
      expect(store.song.settings.loopRange).toBeNull()
      await bar(wrapper, 2).trigger('click')
      expect(store.song.settings.loopRange).toEqual({ start: 2, end: 3 })
      wrapper.unmount()
    })

    it('clears the loop when the one looped bar is pressed again', async () => {
      const store = useSongStore()
      const wrapper = mount(SequencerGrid, { attachTo: document.body })
      await pointer(bar(wrapper, 2), 'pointerdown', { button: 0, buttons: 1 })
      window.dispatchEvent(new Event('pointerup'))
      expect(store.song.settings.loopRange).toEqual({ start: 2, end: 3 })
      await pointer(bar(wrapper, 2), 'pointerdown', { button: 0, buttons: 1 })
      expect(store.song.settings.loopRange).toBeNull()
      // A drag from the cleared bar still sets a range.
      await pointer(bar(wrapper, 3), 'pointerenter', { buttons: 1 })
      expect(store.song.settings.loopRange).toEqual({ start: 2, end: 4 })
      window.dispatchEvent(new Event('pointerup'))
      // A bar inside a longer range narrows the loop to that bar rather than clearing it.
      await pointer(bar(wrapper, 3), 'pointerdown', { button: 0, buttons: 1 })
      window.dispatchEvent(new Event('pointerup'))
      expect(store.song.settings.loopRange).toEqual({ start: 3, end: 4 })
      // The keyboard and a finger tap clear it too.
      await bar(wrapper, 3).trigger('keydown.enter')
      expect(store.song.settings.loopRange).toBeNull()
      await pointer(bar(wrapper, 1), 'pointerdown', { button: 0, buttons: 1, pointerType: 'touch' })
      await bar(wrapper, 1).trigger('click')
      expect(store.song.settings.loopRange).toEqual({ start: 1, end: 2 })
      await bar(wrapper, 1).trigger('click')
      expect(store.song.settings.loopRange).toBeNull()
      wrapper.unmount()
    })

    it('sweeps the loop back with Ctrl and forward with Alt', async () => {
      const store = useSongStore()
      store.addSection({ bars: 4 })
      const wrapper = mount(SequencerGrid, { attachTo: document.body })
      const press = async (index: number, init: PointerEventInit) => {
        await pointer(bar(wrapper, index), 'pointerdown', { button: 0, buttons: 1, ...init })
        // The press is not the start of a drag.
        await pointer(bar(wrapper, 7), 'pointerenter', { buttons: 1 })
        window.dispatchEvent(new Event('pointerup'))
      }
      // With no loop (or none on that side) the bar alone is looped.
      await press(2, { ctrlKey: true })
      expect(store.song.settings.loopRange).toEqual({ start: 2, end: 3 })
      await press(1, { ctrlKey: true })
      expect(store.song.settings.loopRange).toEqual({ start: 1, end: 2 })
      // From a bar outside the loop: stretch the loop on that side out to it.
      await press(4, { ctrlKey: true })
      expect(store.song.settings.loopRange).toEqual({ start: 1, end: 5 })
      await press(0, { altKey: true })
      expect(store.song.settings.loopRange).toEqual({ start: 0, end: 5 })
      // From a bar inside it: drop the looped bars from that bar to the loop's edge.
      await press(1, { ctrlKey: true })
      expect(store.song.settings.loopRange).toEqual({ start: 2, end: 5 })
      await press(4, { altKey: true })
      expect(store.song.settings.loopRange).toEqual({ start: 2, end: 4 })
      await bar(wrapper, 3).trigger('keydown.enter', { metaKey: true })
      expect(store.song.settings.loopRange).toBeNull()
      wrapper.unmount()
    })

    it('moves the loop end with Ctrl+click and the start with Alt+click on a section header', async () => {
      const store = useSongStore()
      const transport = useTransportStore()
      store.addSection({ bars: 2 })
      store.addSection({ bars: 3 })
      // Sections: 0 is bars 0-3, 1 is bars 4-5, 2 is bars 6-8.
      const header = (i: number) => wrapper.get(`[data-testid="grid-section-${i}"]`)
      const wrapper = mount(SequencerGrid, { attachTo: document.body })
      const seek = vi.spyOn(transport, 'seekToStep')

      // With no loop, either key loops the whole section.
      await header(1).trigger('click', { ctrlKey: true })
      expect(store.song.settings.loopRange).toEqual({ start: 4, end: 6 })
      await header(2).trigger('click', { ctrlKey: true })
      expect(store.song.settings.loopRange).toEqual({ start: 4, end: 9 })
      await header(0).trigger('click', { altKey: true })
      expect(store.song.settings.loopRange).toEqual({ start: 0, end: 9 })
      await header(2).trigger('click', { altKey: true })
      expect(store.song.settings.loopRange).toEqual({ start: 6, end: 9 })
      // An end before the start (or a start past the end) loops that section instead.
      await header(0).trigger('click', { metaKey: true })
      expect(store.song.settings.loopRange).toEqual({ start: 0, end: 4 })
      await header(1).trigger('keydown.enter', { altKey: true })
      expect(store.song.settings.loopRange).toEqual({ start: 4, end: 6 })
      expect(seek).not.toHaveBeenCalled()

      // A plain click still puts the cursor there and leaves the loop alone.
      await header(2).trigger('click')
      expect(seek).toHaveBeenCalled()
      expect(store.song.settings.loopRange).toEqual({ start: 4, end: 6 })
    })

    it('loops and extends with the keyboard', async () => {
      const store = useSongStore()
      const wrapper = mount(SequencerGrid)
      await bar(wrapper, 2).trigger('keydown.enter')
      expect(store.song.settings.loopRange).toEqual({ start: 2, end: 3 })
      await bar(wrapper, 0).trigger('keydown.space', { shiftKey: true })
      expect(store.song.settings.loopRange).toEqual({ start: 0, end: 3 })
      await bar(wrapper, 3).trigger('keydown.space')
      expect(store.song.settings.loopRange).toEqual({ start: 3, end: 4 })
    })
  })

  describe('dividing cells', () => {
    const menu = () => document.querySelector<HTMLElement>('[data-testid="divide-menu"]')
    const item = (n: number) => document.querySelector<HTMLButtonElement>(`[data-testid="divide-${n}"]`)!

    async function rightClick(target: { element: Element }, init: MouseEventInit = { clientX: 40, clientY: 50 }) {
      const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, ...init })
      target.element.dispatchEvent(event)
      await nextTick()
      await nextTick()
      return event
    }

    it('opens a menu on right-click that divides the cell, turning it on first', async () => {
      const store = useSongStore()
      const wrapper = mount(SequencerGrid, { attachTo: document.body })
      const section = store.song.sections[0]!
      const channel = store.song.channels[0]!
      expect(menu()).toBeNull()

      const cell = wrapper.get('[data-testid="cell-0-0-4"]')
      const event = await rightClick(cell)
      expect(event.defaultPrevented).toBe(true)
      expect(menu()).not.toBeNull()
      expect(menu()!.style.left).toBe('40px')
      expect(menu()!.style.top).toBe('50px')
      expect(document.querySelector('[data-testid="divide-title"]')!.textContent).toContain('Out 1, A step 5')
      expect(document.querySelectorAll('[role="menuitemradio"]')).toHaveLength(8)
      // An empty cell has no division to mark; 1 is focused as the default.
      expect(item(1).getAttribute('aria-checked')).toBe('false')
      expect(document.activeElement).toBe(item(1))

      item(3).click()
      await nextTick()
      expect(menu()).toBeNull()
      expect(section.steps[channel.id]).toEqual([4])
      expect(section.divisions[channel.id]).toEqual({ 4: 3 })
      expect(cell.classes()).toContain('on')
      expect(cell.classes()).toContain('divided')
      expect(cell.attributes('data-division')).toBe('3')
      expect(cell.attributes('aria-label')).toBe('Out 1, A, step 5, divided into 3')
      expect((cell.element as HTMLElement).style.getPropertyValue('--division')).toBe('3')
      // Focus goes back to the cell.
      expect(document.activeElement).toBe(cell.element)

      // Opening it again marks the current division and focuses it; 1 makes the cell plain again.
      await rightClick(cell)
      expect(item(3).getAttribute('aria-checked')).toBe('true')
      expect(document.activeElement).toBe(item(3))
      item(1).click()
      await nextTick()
      expect(section.steps[channel.id]).toEqual([4])
      expect(section.divisions).toEqual({})
      expect(cell.classes()).not.toContain('divided')
      expect(cell.attributes('aria-label')).toBe('Out 1, A, step 5')
      wrapper.unmount()
    })

    it('never ties a divided cell to its neighbours', async () => {
      const store = useSongStore()
      const wrapper = mount(SequencerGrid)
      const section = store.song.sections[0]!
      const channel = store.song.channels[0]!
      store.setStep(section.id, channel.id, 0, true)
      store.setStep(section.id, channel.id, 1, true)
      store.setStep(section.id, channel.id, 2, true)
      await nextTick()
      const cell = (s: number) => wrapper.get(`[data-testid="cell-0-0-${s}"]`)
      expect(cell(0).classes()).toContain('tie-next')
      expect(cell(1).classes()).toContain('tie-prev')
      expect(cell(1).classes()).toContain('tie-next')

      store.setDivision(section.id, channel.id, 1, 2)
      await nextTick()
      expect(cell(0).classes()).not.toContain('tie-next')
      expect(cell(1).classes()).not.toContain('tie-prev')
      expect(cell(1).classes()).not.toContain('tie-next')
      expect(cell(2).classes()).not.toContain('tie-prev')
      expect(cell(1).classes()).toContain('divided')
      wrapper.unmount()
    })

    it('applies the choice to every gate of the selected block when opened on one of its cells', async () => {
      const store = useSongStore()
      const editor = useEditorStore()
      const wrapper = mount(SequencerGrid, { attachTo: document.body })
      const section = store.song.sections[0]!
      const [c0, c1] = store.song.channels
      store.setStep(section.id, c0!.id, 0, true)
      store.setStep(section.id, c1!.id, 2, true)
      store.setStep(section.id, c1!.id, 6, true) // outside the block
      editor.selectCell({ channel: 0, step: 0 })
      editor.extendTo({ channel: 1, step: 3 })
      await nextTick()

      // Right-click on an empty cell inside the block: the block's gates are divided, the cell stays off.
      await rightClick(wrapper.get('[data-testid="cell-0-0-1"]'))
      expect(document.querySelector('[data-testid="divide-title"]')!.textContent).toContain('selected block (2 tracks × 4 steps)')
      expect(item(1).getAttribute('aria-checked')).toBe('true')
      item(4).click()
      await nextTick()
      expect(section.steps[c0!.id]).toEqual([0])
      expect(section.steps[c1!.id]).toEqual([2, 6])
      expect(section.divisions).toEqual({ [c0!.id]: { 0: 4 }, [c1!.id]: { 2: 4 } })
      expect(editor.selection).toEqual({ channelStart: 0, channelEnd: 2, stepStart: 0, stepEnd: 4 })

      // A block of mixed divisions marks each of them.
      store.setDivision(section.id, c0!.id, 0, 2)
      await rightClick(wrapper.get('[data-testid="cell-1-0-2"]'))
      expect(item(2).getAttribute('aria-checked')).toBe('true')
      expect(item(4).getAttribute('aria-checked')).toBe('true')
      expect(item(1).getAttribute('aria-checked')).toBe('false')
      expect(document.activeElement).toBe(item(2))

      // Outside the block the menu is for that one cell.
      await rightClick(wrapper.get('[data-testid="cell-1-0-6"]'))
      expect(document.querySelector('[data-testid="divide-title"]')!.textContent).toContain('Out 2, A step 7')
      item(8).click()
      await nextTick()
      expect(section.divisions[c1!.id]).toEqual({ 2: 4, 6: 8 })
      expect(section.divisions[c0!.id]).toEqual({ 0: 2 })
      wrapper.unmount()
    })

    it('walks the menu with the keyboard, takes a digit, and closes on Escape or a press outside', async () => {
      const store = useSongStore()
      const wrapper = mount(SequencerGrid, { attachTo: document.body })
      const section = store.song.sections[0]!
      const channel = store.song.channels[0]!
      const cell = wrapper.get('[data-testid="cell-0-0-0"]')
      const press = (key: string) => {
        const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
        document.activeElement!.dispatchEvent(event)
        return event
      }

      // The Menu key fires contextmenu with no pointer position: the menu sits on the cell.
      await rightClick(cell, { clientX: 0, clientY: 0 })
      expect(menu()).not.toBeNull()
      expect(document.activeElement).toBe(item(1))
      press('ArrowDown')
      expect(document.activeElement).toBe(item(2))
      press('ArrowUp')
      press('ArrowUp')
      expect(document.activeElement).toBe(item(8))
      press('End')
      expect(document.activeElement).toBe(item(8))
      press('Home')
      expect(document.activeElement).toBe(item(1))
      expect(press('Escape').defaultPrevented).toBe(true)
      await nextTick()
      expect(menu()).toBeNull()
      expect(document.activeElement).toBe(cell.element)
      expect(section.steps[channel.id]).toBeUndefined()

      // A digit picks that division outright, and the grid's own shortcuts stay quiet.
      await rightClick(cell)
      expect(press('5').defaultPrevented).toBe(true)
      await nextTick()
      expect(menu()).toBeNull()
      expect(section.divisions[channel.id]).toEqual({ 0: 5 })

      // A press anywhere outside closes it without a choice.
      await rightClick(cell)
      document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
      await nextTick()
      expect(menu()).toBeNull()
      expect(section.divisions[channel.id]).toEqual({ 0: 5 })

      // So does the grid losing the cell.
      await rightClick(cell)
      store.updateSection(section.id, { bars: 1 })
      await nextTick()
      expect(menu()).toBeNull()
      wrapper.unmount()
      expect(menu()).toBeNull()
    })

    it('closes the menu when the window scrolls or resizes, or the song changes', async () => {
      const store = useSongStore()
      const wrapper = mount(SequencerGrid, { attachTo: document.body })
      const cell = wrapper.get('[data-testid="cell-0-0-0"]')
      await rightClick(cell)
      expect(menu()).not.toBeNull()
      window.dispatchEvent(new Event('scroll'))
      await nextTick()
      expect(menu()).toBeNull()

      await rightClick(cell)
      window.dispatchEvent(new Event('resize'))
      await nextTick()
      expect(menu()).toBeNull()

      await rightClick(cell)
      store.removeChannel(store.song.channels[7]!.id)
      await nextTick()
      expect(menu()).toBeNull()

      await rightClick(wrapper.get('[data-testid="cell-0-0-0"]'))
      store.newSong()
      await nextTick()
      expect(menu()).toBeNull()
      wrapper.unmount()
    })
  })
})
