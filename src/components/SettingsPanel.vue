<script setup lang="ts">
import { computed } from 'vue'
import { CLOCK_NOTE, CLOCK_PULSES_PER_QUARTER, noteName } from '../core/midi'
import { outputForNote } from '../core/module'
import { MAX_CHANNELS } from '../core/song'
import { numberFrom as num } from '../dom'
import { useSongStore } from '../stores/song'

const store = useSongStore()
const settings = computed(() => store.song.settings)

/** A note as the help names it, with its module output when it is on the panel: "C7 (96, output 61)". */
function noteWhere(note: number): string {
  const output = outputForNote(note, settings.value.baseNote)
  return `${noteName(note)} (${output === null ? note : `${note}, output ${output + 1}`})`
}

/** The measure trigger and global reset are optional: an empty field means none. */
function optionalNote(event: Event): number | null {
  const text = (event.target as HTMLInputElement).value.trim()
  return text === '' || !Number.isFinite(Number(text)) ? null : Number(text)
}
</script>

<template>
  <section class="panel" aria-labelledby="settings-heading">
    <h2 id="settings-heading">Module settings</h2>
    <div class="fields">
      <label>
        <span>MIDI channel</span>
        <input
          type="number"
          min="1"
          max="16"
          :value="settings.midiChannel"
          data-testid="midi-channel"
          @change="store.updateSettings({ midiChannel: num($event) })"
        />
      </label>
      <label>
        <span>Base note (output 1)</span>
        <input
          type="number"
          min="0"
          :max="127 - (MAX_CHANNELS - 1)"
          :value="settings.baseNote"
          data-testid="base-note"
          @change="store.updateSettings({ baseNote: num($event) })"
        />
      </label>
      <label>
        <span>Velocity</span>
        <input
          type="number"
          min="1"
          max="127"
          :value="settings.velocity"
          data-testid="velocity"
          @change="store.updateSettings({ velocity: num($event) })"
        />
      </label>
      <label>
        <span>Play gate note</span>
        <input
          type="number"
          min="0"
          max="127"
          :value="settings.playGateNote"
          data-testid="play-gate-note"
          @change="store.updateSettings({ playGateNote: num($event) })"
        />
      </label>
      <label title="Optional: a note pulsed at the start of every bar. Leave empty for none.">
        <span>Measure trigger note</span>
        <input
          type="number"
          min="0"
          max="127"
          placeholder="none"
          :value="settings.measureTriggerNote ?? ''"
          data-testid="measure-trigger-note"
          @change="store.updateSettings({ measureTriggerNote: optionalNote($event) })"
        />
      </label>
      <label title="Optional: a note pulsed once whenever the song stops (not when it pauses). Leave empty for none.">
        <span>Global reset note</span>
        <input
          type="number"
          min="0"
          max="127"
          placeholder="none"
          :value="settings.globalResetNote ?? ''"
          data-testid="global-reset-note"
          @change="store.updateSettings({ globalResetNote: optionalNote($event) })"
        />
      </label>
    </div>
    <details class="note">
      <summary>How the outputs map</summary>
      <p class="muted">
      Output 1 = {{ noteName(settings.baseNote) }} ({{ settings.baseNote }}), output {{ MAX_CHANNELS }} =
      {{ noteName(settings.baseNote + MAX_CHANNELS - 1) }} ({{ settings.baseNote + MAX_CHANNELS - 1 }}). A gate stays
      high for every step it is drawn on and only drops at the next empty step. While the song is playing, the
      x{{ CLOCK_PULSES_PER_QUARTER }} clock on {{ noteName(CLOCK_NOTE) }} ({{ CLOCK_NOTE }}) pulses
      {{ CLOCK_PULSES_PER_QUARTER }} times per quarter note and the play gate on {{ noteName(settings.playGateNote) }}
      ({{ settings.playGateNote }}) is held high; it drops when the song pauses or stops. The module's 64th output is
      note {{ settings.baseNote + MAX_CHANNELS + 1 }}.
      <template v-if="settings.measureTriggerNote !== null">
        The measure trigger on {{ noteWhere(settings.measureTriggerNote) }} pulses at the start of every bar,
        following each section's time signature.
      </template>
      <template v-else>Set a measure trigger note to pulse an output at the start of every bar.</template>
      {{ ' ' }}
      <template v-if="settings.globalResetNote !== null">
        The global reset on {{ noteWhere(settings.globalResetNote) }} pulses once whenever the song stops, but not when
        it pauses.
      </template>
      <template v-else>Set a global reset note to pulse an output whenever the song stops.</template>
      </p>
    </details>
  </section>
</template>

<style scoped>
/* A compact grid, so the panel stays short beside the others in the settings drawer. */
.fields {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(78px, 1fr));
  gap: 10px 8px;
  align-items: end;
}

.fields input {
  width: 100%;
}

.note {
  margin: 10px 0 0;
  font-size: 12px;
}

.note summary {
  cursor: pointer;
  color: var(--text-muted);
  width: fit-content;
}

.note summary:hover {
  color: var(--accent-light);
}

.note p {
  margin: 6px 0 0;
}
</style>
