import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it } from 'vitest'
import { useSongStore } from '../stores/song'
import SettingsPanel from './SettingsPanel.vue'

describe('SettingsPanel', () => {
  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
  })

  it('edits and clamps module settings', async () => {
    const store = useSongStore()
    const wrapper = mount(SettingsPanel)
    await wrapper.get('[data-testid="midi-channel"]').setValue('10')
    await wrapper.get('[data-testid="base-note"]').setValue('48')
    await wrapper.get('[data-testid="velocity"]').setValue('500')
    expect(wrapper.find('[data-testid="gate-length"]').exists()).toBe(false)
    expect(store.song.settings).toMatchObject({ midiChannel: 10, baseNote: 48, velocity: 127 })
    expect(wrapper.text()).toContain('Output 1 = C3 (48)')
    expect(wrapper.text()).toContain('output 62 = C#8 (109)')
    expect(wrapper.text()).toContain('x16 clock on D7 (98) pulses 16 times per quarter note')
    expect(wrapper.text()).toContain('play gate on D#7 (99)')
    await wrapper.get('[data-testid="play-gate-note"]').setValue('100')
    expect(store.song.settings.playGateNote).toBe(100)
    expect(wrapper.text()).toContain('play gate on E7 (100)')
    expect(wrapper.text()).toContain("module's 64th output is note 111")
  })

  it('sets and clears the optional measure trigger note', async () => {
    const store = useSongStore()
    const wrapper = mount(SettingsPanel)
    const input = wrapper.get('[data-testid="measure-trigger-note"]')
    expect(store.song.settings.measureTriggerNote).toBeNull()
    expect((input.element as HTMLInputElement).value).toBe('')
    await input.setValue('96')
    expect(store.song.settings.measureTriggerNote).toBe(96)
    expect(wrapper.text()).toContain('measure trigger on C7 (96, output 61) pulses at the start of every bar')
    await input.setValue('500')
    expect(store.song.settings.measureTriggerNote).toBe(127)
    await input.setValue('')
    expect(store.song.settings.measureTriggerNote).toBeNull()
    expect(wrapper.text()).not.toContain('measure trigger on')
  })

  it('sets and clears the optional global reset note', async () => {
    const store = useSongStore()
    const wrapper = mount(SettingsPanel)
    const input = wrapper.get('[data-testid="global-reset-note"]')
    expect((input.element as HTMLInputElement).value).toBe('')
    await input.setValue('97')
    expect(store.song.settings.globalResetNote).toBe(97)
    expect(store.song.settings.measureTriggerNote).toBeNull()
    expect(wrapper.text()).toContain('global reset on C#7 (97, output 62) pulses once whenever the song stops')
    await input.setValue('')
    expect(store.song.settings.globalResetNote).toBeNull()
    expect(wrapper.text()).not.toContain('global reset on')
  })
})
