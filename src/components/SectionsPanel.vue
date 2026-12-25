<script setup lang="ts">
import { ref } from 'vue'
import {
  MAX_BARS,
  MAX_SWING,
  MAX_TEMPO,
  MIN_BARS,
  MIN_SWING,
  MIN_TEMPO,
  SUBDIVISIONS,
  TIME_SIGNATURE_UNITS,
  type Section,
} from '../core/song'
import { formatDuration } from '../core/timing'
import { numberFrom as num } from '../dom'
import { useSongStore } from '../stores/song'

const store = useSongStore()

// ---- drag-and-drop reordering ---------------------------------------------
// Only the grip is draggable, so selecting text in the name input or dragging
// a number spinner never starts a row drag. Native HTML5 drag events do the
// rest; the drop target is the gap above or below the hovered row, whichever
// half the pointer is in.
type DropSide = 'before' | 'after'
interface DropTarget {
  index: number
  side: DropSide
}

/** Section currently being dragged. */
const draggingId = ref<string | null>(null)
const dropTarget = ref<DropTarget | null>(null)

function onDragStart(section: Section, event: DragEvent) {
  draggingId.value = section.id
  const dt = event.dataTransfer
  if (dt) {
    dt.effectAllowed = 'move'
    // Firefox refuses to start a drag without data.
    dt.setData('text/plain', section.id)
    // Show the whole row under the pointer rather than just the grip.
    const row = event.currentTarget as HTMLElement | null
    if (row && typeof dt.setDragImage === 'function') dt.setDragImage(row, 12, row.offsetHeight / 2)
  }
}

function onDragOver(index: number, event: DragEvent) {
  if (!draggingId.value) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
  const row = event.currentTarget as HTMLElement | null
  const rect = row?.getBoundingClientRect()
  const side: DropSide = rect && Number.isFinite(event.clientY) && event.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
  const next = { index, side }
  if (dropTarget.value?.index !== next.index || dropTarget.value?.side !== next.side) dropTarget.value = next
}

function onDragLeave(index: number, event: DragEvent) {
  // dragleave bubbles up from every cell the pointer crosses; only a move
  // out of the row itself should clear the indicator.
  const row = event.currentTarget as HTMLElement | null
  const next = event.relatedTarget
  if (row && next instanceof Node && row.contains(next)) return
  if (dropTarget.value?.index === index) dropTarget.value = null
}

function onDrop(event: DragEvent) {
  event.preventDefault()
  const id = draggingId.value
  const target = dropTarget.value
  if (id && target) {
    const sections = store.song.sections
    const from = sections.findIndex((s) => s.id === id)
    const insertAt = target.side === 'before' ? target.index : target.index + 1
    // The dragged row leaves the list before it is re-inserted.
    const to = insertAt > from ? insertAt - 1 : insertAt
    store.moveSectionTo(id, to)
  }
  endDrag()
}

function endDrag() {
  draggingId.value = null
  dropTarget.value = null
}

function dropClass(index: number): Record<string, boolean> {
  const target = dropTarget.value
  return {
    'drop-before': target?.index === index && target.side === 'before',
    'drop-after': target?.index === index && target.side === 'after',
  }
}

/** Arrow keys on the handle nudge the section, as a keyboard alternative to dragging. */
function onHandleKey(section: Section, event: KeyboardEvent) {
  const delta = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0
  if (!delta) return
  event.preventDefault()
  store.moveSection(section.id, delta)
}

function onTempo(section: Section, event: Event) {
  const raw = (event.target as HTMLInputElement).value.trim()
  store.updateSection(section.id, { tempo: raw === '' ? null : Number(raw) })
}

// ---- swing ------------------------------------------------------------------
// A section follows the swing of the one before it until it is given a different value, so
// entering the value it would inherit anyway leaves it (or puts it back to) inheriting.
//
// While the field of an inheriting section has focus it holds the inherited number rather than
// nothing, so the arrow keys and the stepper count from there: from an empty field the browser
// counts from the minimum, which would drop the section to straight.

/** The section whose swing field has focus. Not reactive: a render mid-step would undo the step. */
let swingFocus: string | null = null

function swingValue(section: Section, index: number): number | '' {
  return section.swing ?? (swingFocus === section.id ? store.resolvedSwings[index]! : '')
}

function onSwing(section: Section, index: number, event: Event) {
  const raw = (event.target as HTMLInputElement).value.trim()
  const swing = raw === '' ? null : Number(raw)
  const inherits = index > 0 && swing === store.resolvedSwings[index - 1]
  store.updateSection(section.id, { swing: inherits ? null : swing })
}

function onSwingFocus(section: Section, index: number, event: FocusEvent) {
  swingFocus = section.id
  if (section.swing !== null) return
  const input = event.target as HTMLInputElement
  input.value = `${store.resolvedSwings[index]}`
  input.select()
}

/** A click puts the caret in the inherited number; select it, so typing replaces it. */
function onSwingClick(section: Section, index: number, event: MouseEvent) {
  const input = event.target as HTMLInputElement
  if (section.swing === null && input.value === `${store.resolvedSwings[index]}`) input.select()
}

function onSwingBlur(section: Section, event: FocusEvent) {
  swingFocus = null
  ;(event.target as HTMLInputElement).value = `${section.swing ?? ''}`
}

function onBeats(section: Section, event: Event) {
  store.updateSection(section.id, { timeSignature: { ...section.timeSignature, beats: num(event) } })
}

function onUnit(section: Section, event: Event) {
  const unit = num(event) as Section['timeSignature']['unit']
  store.updateSection(section.id, { timeSignature: { ...section.timeSignature, unit } })
}

function onSubdivision(section: Section, event: Event) {
  store.updateSection(section.id, { subdivision: num(event) as Section['subdivision'] })
}

function remove(section: Section) {
  const hasNotes = Object.keys(section.steps).length > 0
  if (hasNotes && typeof window !== 'undefined' && !window.confirm(`Delete section "${section.name}" and its notes?`)) return
  store.removeSection(section.id)
}
</script>

<template>
  <section class="panel" aria-labelledby="sections-heading">
    <div class="head">
      <h2 id="sections-heading">Sections</h2>
      <button class="primary" data-testid="add-section" @click="store.addSection()">+ Add section</button>
    </div>
    <p v-if="store.song.sections.length === 0" class="muted">No sections yet. Add one to start drawing gates.</p>
    <div v-else class="table-scroll">
      <table class="sections" data-testid="sections-table">
      <thead>
        <tr>
          <th class="sr-only">Reorder</th>
          <th>#</th>
          <th>Name</th>
          <th>Tempo</th>
          <th>Time sig.</th>
          <th>Bars</th>
          <th>Steps / beat</th>
          <th>Swing %</th>
          <th>Length</th>
          <th class="sr-only">Actions</th>
        </tr>
      </thead>
      <tbody>
        <tr
          v-for="(section, index) in store.song.sections"
          :key="section.id"
          :class="[{ dragging: draggingId === section.id }, dropClass(index)]"
          :data-testid="`section-row-${index}`"
          @dragstart="onDragStart(section, $event)"
          @dragover="onDragOver(index, $event)"
          @dragleave="onDragLeave(index, $event)"
          @drop="onDrop($event)"
          @dragend="endDrag"
        >
          <td class="handle-cell">
            <button
              class="icon handle"
              type="button"
              draggable="true"
              title="Drag to reorder (↑/↓ keys also move)"
              :aria-label="`Reorder section ${section.name}`"
              data-testid="section-handle"
              @keydown="onHandleKey(section, $event)"
            >
              ⋮⋮
            </button>
          </td>
          <td class="mono muted">{{ index + 1 }}</td>
          <td>
            <input
              class="name"
              type="text"
              :value="section.name"
              aria-label="Section name"
              data-testid="section-name"
              @change="store.updateSection(section.id, { name: ($event.target as HTMLInputElement).value })"
            />
          </td>
          <td>
            <span
              v-if="section.tempo === null"
              class="muted inherit"
              :title="`Inherits ${store.resolvedTempos[index]} BPM`"
              data-testid="tempo-inherited"
              >↳<span class="sr-only"> inherits {{ store.resolvedTempos[index] }}</span></span
            >
            <input
              type="number"
              :min="MIN_TEMPO"
              :max="MAX_TEMPO"
              step="0.5"
              :value="section.tempo ?? ''"
              :placeholder="`${store.resolvedTempos[index]}`"
              :title="section.tempo === null ? `Inherits ${store.resolvedTempos[index]} BPM` : 'BPM'"
              aria-label="Tempo"
              data-testid="section-tempo"
              @change="onTempo(section, $event)"
            />
          </td>
          <td>
            <div class="sig">
              <input
                type="number"
                min="1"
                max="32"
                :value="section.timeSignature.beats"
                aria-label="Beats per bar"
                data-testid="section-beats"
                @change="onBeats(section, $event)"
              />
              <span>/</span>
              <select :value="section.timeSignature.unit" aria-label="Beat unit" data-testid="section-unit" @change="onUnit(section, $event)">
                <option v-for="u in TIME_SIGNATURE_UNITS" :key="u" :value="u">{{ u }}</option>
              </select>
            </div>
          </td>
          <td>
            <input
              type="number"
              :min="MIN_BARS"
              :max="MAX_BARS"
              :value="section.bars"
              aria-label="Bars"
              data-testid="section-bars"
              @change="store.updateSection(section.id, { bars: num($event) })"
            />
          </td>
          <td>
            <select :value="section.subdivision" aria-label="Steps per beat" data-testid="section-subdivision" @change="onSubdivision(section, $event)">
              <option v-for="s in SUBDIVISIONS" :key="s" :value="s">{{ s }}</option>
            </select>
          </td>
          <td>
            <span
              v-if="section.swing === null"
              class="muted inherit"
              :title="`Inherits ${store.resolvedSwings[index]} % swing`"
              data-testid="swing-inherited"
              >↳<span class="sr-only"> inherits {{ store.resolvedSwings[index] }}</span></span
            >
            <input
              type="number"
              :min="MIN_SWING"
              :max="MAX_SWING"
              step="1"
              :value="swingValue(section, index)"
              :placeholder="`${store.resolvedSwings[index]}`"
              :title="
                section.swing === null
                  ? `Inherits ${store.resolvedSwings[index]} % swing`
                  : `Swing: ${MIN_SWING} % is straight, 67 % a triplet feel, ${MAX_SWING} % the hardest shuffle`
              "
              class="swing"
              aria-label="Swing"
              data-testid="section-swing"
              @focus="onSwingFocus(section, index, $event)"
              @click="onSwingClick(section, index, $event)"
              @change="onSwing(section, index, $event)"
              @blur="onSwingBlur(section, $event)"
            />
          </td>
          <td class="mono muted length">
            {{ store.timeline[index]?.stepCount }} steps · {{ formatDuration(store.timeline[index]?.duration ?? 0) }}
          </td>
          <td class="actions">
            <button class="icon" title="Move up" :disabled="index === 0" data-testid="section-up" @click="store.moveSection(section.id, -1)">↑</button>
            <button class="icon" title="Move down" :disabled="index === store.song.sections.length - 1" data-testid="section-down" @click="store.moveSection(section.id, 1)">↓</button>
            <button class="icon" title="Duplicate" data-testid="section-duplicate" @click="store.duplicateSection(section.id)">⧉</button>
            <button class="icon" title="Clear notes" data-testid="section-clear" @click="store.clearSection(section.id)">⌫</button>
            <button class="icon danger" title="Delete section" data-testid="section-delete" @click="remove(section)">✕</button>
          </td>
        </tr>
      </tbody>
      </table>
    </div>
  </section>
</template>

<style scoped>
.head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 8px;
}

.head h2 {
  margin: 0;
}

@media (max-width: 767px) {
  .head {
    flex-wrap: wrap;
    gap: 8px;
  }
}

/*
 * Nine columns of inputs do not fit a phone: the table scrolls sideways within the panel.
 * Positioned so the absolutely placed .sr-only header cells stay inside the scroll area
 * instead of widening the page.
 */
.table-scroll {
  position: relative;
  overflow-x: auto;
}

.sections {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
}

.sections th {
  text-align: left;
  font-weight: 500;
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--text-dim);
  padding: 4px 6px;
}

.sections td {
  padding: 4px 6px;
  vertical-align: middle;
  white-space: nowrap;
}

/*
 * The panel shares its line with the module settings, editor and song panels, so the
 * table is kept compact: narrow inputs, tight cells, and the length allowed to wrap.
 */
.sections th,
.sections td {
  padding: 3px;
}

.sections input,
.sections select {
  padding: 5px 5px;
}

.sections input[type='number'] {
  width: 4.6em;
}

/* Swing is at most two digits. */
.sections input.swing {
  width: 3.8em;
}

.sections td.length {
  white-space: normal;
  min-width: 5.5em;
  font-size: 12px;
  line-height: 1.3;
}

.sections button.icon {
  padding: 4px 6px;
}

.name {
  width: 70px;
}

.sig {
  display: flex;
  align-items: center;
  gap: 4px;
}

.sections .sig input {
  width: 3.2em;
}

/*
 * An inherited tempo or swing is marked with an arrow before its input; the input's
 * placeholder already shows the value, so the arrow alone keeps the column narrow.
 */
.inherit {
  margin-right: 2px;
  cursor: help;
}

.actions {
  display: flex;
  gap: 2px;
}

.handle-cell {
  width: 1px;
  padding-right: 0;
}

.handle {
  cursor: grab;
  color: var(--text-muted);
  letter-spacing: -0.3em;
  padding-left: 4px;
  padding-right: calc(4px + 0.3em);
  touch-action: none;
  user-select: none;
}

.handle:hover {
  color: var(--text);
}

.handle:active,
tr.dragging .handle {
  cursor: grabbing;
}

tr.dragging {
  opacity: 0.4;
}

/* Insertion line between rows while dragging. */
tr.drop-before td {
  box-shadow: inset 0 2px 0 var(--accent-light);
}

tr.drop-after td {
  box-shadow: inset 0 -2px 0 var(--accent-light);
}
</style>
