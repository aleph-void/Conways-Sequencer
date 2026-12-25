import { enableMidi, expect, midiLog, storedSong, test, type MidiLogEntry } from './fixtures'

test.describe('sections', () => {
  test('adds sections that inherit tempo and reshape the grid', async ({ midiPage: page }) => {
    await page.getByTestId('add-section').click()
    const rows = page.getByTestId('sections-table').locator('tbody tr')
    await expect(rows).toHaveCount(2)
    await expect(rows.nth(1).getByTestId('tempo-inherited')).toContainText('120')

    await rows.nth(0).getByTestId('section-tempo').fill('90')
    await rows.nth(0).getByTestId('section-tempo').press('Tab')
    await expect(rows.nth(1).getByTestId('tempo-inherited')).toContainText('90')
    await expect(page.getByTestId('grid-section-1')).toContainText('90 BPM')

    await rows.nth(1).getByTestId('section-beats').fill('7')
    await rows.nth(1).getByTestId('section-beats').press('Tab')
    await rows.nth(1).getByTestId('section-unit').selectOption('8')
    await rows.nth(1).getByTestId('section-bars').fill('2')
    await rows.nth(1).getByTestId('section-bars').press('Tab')
    await rows.nth(1).getByTestId('section-subdivision').selectOption('2')
    await expect(rows.nth(1)).toContainText('28 steps')
    await expect(page.getByTestId('grid-section-1')).toContainText('7/8 · 2 bars')
    await expect(page.locator('[data-testid="channel-row-0"] .cell')).toHaveCount(64 + 28)

    await rows.nth(1).getByTestId('section-tempo').fill('140')
    await rows.nth(1).getByTestId('section-tempo').press('Tab')
    await expect(rows.nth(1).getByTestId('tempo-inherited')).toHaveCount(0)
    await expect(page.getByTestId('grid-section-1')).toContainText('140 BPM')
  })
})

test.describe('inherited swing', () => {
  test('follows the section before until given a different value', async ({ midiPage: page }) => {
    await page.getByTestId('add-section').click()
    const swing = page.getByTestId('section-swing')
    const inherited = page.getByTestId('section-row-1').getByTestId('swing-inherited')
    await swing.nth(0).fill('66')
    await swing.nth(0).press('Tab')
    await expect(inherited).toContainText('66')

    // The arrow keys count from the inherited value, and back onto it is inheriting again.
    await swing.nth(1).focus()
    await page.keyboard.press('ArrowUp')
    await expect(swing.nth(1)).toHaveValue('67')
    await expect(inherited).toHaveCount(0)
    await page.keyboard.press('ArrowDown')
    await expect(inherited).toContainText('66')
    await page.keyboard.press('ArrowDown')
    await expect(swing.nth(1)).toHaveValue('65')
    await page.keyboard.press('ArrowUp')
    await page.keyboard.press('Tab')
    await expect(swing.nth(1)).toHaveValue('')

    // So does the stepper.
    const box = (await swing.nth(1).boundingBox())!
    await swing.nth(1).hover()
    await page.mouse.click(box.x + box.width - 10, box.y + box.height / 2 - 4)
    await expect(swing.nth(1)).toHaveValue('67')

    // Clicking in and typing replaces the inherited value.
    await swing.nth(1).fill('')
    await swing.nth(1).press('Tab')
    await expect(inherited).toContainText('66')
    await swing.nth(1).click({ position: { x: 10, y: 10 } })
    await page.keyboard.type('70')
    await page.keyboard.press('Tab')
    await expect(swing.nth(1)).toHaveValue('70')
  })
})

test.describe('drawing gates', () => {
  test('undoes a gate drawn right after editing a field', async ({ midiPage: page }) => {
    const cell = page.getByTestId('cell-0-0-1')
    await page.getByTestId('section-tempo').fill('90')
    await cell.click()
    await expect(cell).toHaveAttribute('aria-checked', 'true')
    await page.keyboard.press('Control+z')
    await expect(cell).toHaveAttribute('aria-checked', 'false')
    // The tempo was committed as a step of its own.
    await expect(page.getByTestId('grid-section-0')).toContainText('90 BPM')
    await page.keyboard.press('Control+z')
    await expect(page.getByTestId('grid-section-0')).toContainText('120 BPM')
  })

  test('reorders sections by dragging their handles and duplicates them', async ({ midiPage: page }) => {
    const rows = page.getByTestId('sections-table').locator('tbody tr')
    await page.getByTestId('add-section').click()
    await page.getByTestId('add-section').click()
    await rows.nth(1).getByTestId('section-name').fill('B')
    await rows.nth(1).getByTestId('section-name').press('Tab')
    await rows.nth(2).getByTestId('section-name').fill('C')
    await rows.nth(2).getByTestId('section-name').press('Tab')
    const names = () => rows.locator('[data-testid="section-name"]').evaluateAll((els) => els.map((el) => (el as HTMLInputElement).value))
    expect(await names()).toEqual(['A', 'B', 'C'])

    // Give A a gate so the grid proves the section itself moved, not just its name.
    await page.getByTestId('cell-0-0-0').click()

    // Drag A's handle to the lower half of C's row: A lands last.
    const handle = rows.nth(0).getByTestId('section-handle')
    const target = (await rows.nth(2).boundingBox())!
    const grip = (await handle.boundingBox())!
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2)
    await page.mouse.down()
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2 + 10, { steps: 3 })
    await page.mouse.move(target.x + target.width / 2, target.y + target.height * 0.8, { steps: 10 })
    // One more nudge so the browser delivers a dragover at the final position.
    await page.mouse.move(target.x + target.width / 2, target.y + target.height * 0.8 + 1)
    await expect(rows.nth(2)).toHaveClass(/drop-after/)
    await page.mouse.up()
    expect(await names()).toEqual(['B', 'C', 'A'])
    await expect(page.getByTestId('grid-section-2')).toContainText('A')
    await expect(page.getByTestId('cell-0-2-0')).toHaveAttribute('aria-checked', 'true')
    await expect(page.getByTestId('cell-0-0-0')).toHaveAttribute('aria-checked', 'false')
    // Nothing is left in a drag state.
    await expect(rows.nth(2)).not.toHaveClass(/dragging|drop-/)

    // Duplicate C: the copy lands right after it with the same settings and notes.
    await page.getByTestId('cell-0-1-5').click()
    await rows.nth(1).getByTestId('section-duplicate').click()
    expect(await names()).toEqual(['B', 'C', 'C copy', 'A'])
    await expect(page.getByTestId('cell-0-1-5')).toHaveAttribute('aria-checked', 'true')
    await expect(page.getByTestId('cell-0-2-5')).toHaveAttribute('aria-checked', 'true')
    await expect(page.getByTestId('cell-0-3-0')).toHaveAttribute('aria-checked', 'true')

    // The new order survives a reload.
    await page.reload()
    expect(await names()).toEqual(['B', 'C', 'C copy', 'A'])
  })

  test('click toggles, drag paints, and the song survives a reload', async ({ midiPage: page }) => {
    const cell = (c: number, s: number) => page.getByTestId(`cell-${c}-0-${s}`)
    await cell(0, 0).click()
    await expect(cell(0, 0)).toHaveAttribute('aria-checked', 'true')
    await cell(0, 0).click()
    await expect(cell(0, 0)).toHaveAttribute('aria-checked', 'false')

    // Drag across four cells on channel 1.
    const start = await cell(1, 4).boundingBox()
    const end = await cell(1, 7).boundingBox()
    if (!start || !end) throw new Error('cells not laid out')
    await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2)
    await page.mouse.down()
    await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 8 })
    await page.mouse.up()
    for (const s of [4, 5, 6, 7]) await expect(cell(1, s)).toHaveAttribute('aria-checked', 'true')
    await expect(cell(1, 8)).toHaveAttribute('aria-checked', 'false')

    await page.getByTestId('channel-name').first().fill('Kick')
    await page.getByTestId('channel-name').first().press('Tab')
    await expect(page.getByTestId('autosave-status')).toContainText('Autosaved at')
    await expect(page.getByTestId('autosave-status')).toHaveAttribute('data-save-state', 'saved')
    await expect.poll(async () => (await storedSong(page)).channels?.[0]?.name).toBe('Kick')

    await page.reload()
    for (const s of [4, 5, 6, 7]) await expect(cell(1, s)).toHaveAttribute('aria-checked', 'true')
    await expect(page.getByTestId('channel-name').first()).toHaveValue('Kick')
    await expect(page.getByTestId('autosave-status')).toHaveAttribute('data-save-state', 'idle')
  })

  test('selects a block across tracks, copies it and pastes it where the cursor is', async ({ midiPage: page }) => {
    const cell = (c: number, s: number) => page.getByTestId(`cell-${c}-0-${s}`)
    const checked = async (c: number, from: number, to: number) => {
      const out: string[] = []
      for (let s = from; s < to; s++) out.push((await cell(c, s).getAttribute('aria-checked')) ?? '')
      return out.map((v) => (v === 'true' ? 'x' : '.')).join('')
    }
    // Two tracks: a kick-ish pattern on 1 and an off-beat on 2.
    for (const s of [0, 2]) await cell(1, s).click()
    await cell(2, 1).click()
    await cell(2, 5).click() // outside the block to be copied

    // Shift+drag from channel 1 step 0 to channel 2 step 3 selects the block and paints nothing.
    const start = (await cell(1, 0).boundingBox())!
    const end = (await cell(2, 3).boundingBox())!
    await page.keyboard.down('Shift')
    await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2)
    await page.mouse.down()
    await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 6 })
    await page.mouse.up()
    await page.keyboard.up('Shift')
    await expect(page.getByTestId('selection-size')).toHaveText('2 tracks × 4 steps selected')
    await expect(page.locator('.cell.selected')).toHaveCount(8)
    expect(await checked(1, 0, 4)).toBe('x.x.')
    expect(await checked(2, 0, 4)).toBe('.x..')

    await page.keyboard.press('Control+c')
    await expect(page.getByTestId('paste')).toBeVisible()

    // Clicking the section header puts the cursor under the pointer: the start of bar 2 (step 16),
    // which shows as the paused position in the transport.
    const header = (await page.getByTestId('grid-section-0').boundingBox())!
    const cellWidth = start.width
    await page.getByTestId('grid-section-0').click({ position: { x: 16 * cellWidth + 3, y: header.height / 2 } })
    await expect(page.getByTestId('position')).toHaveText('0:02')
    await expect(page.getByTestId('section-readout')).toContainText('A · bar 2 · beat 1')
    await expect(page.getByTestId('play')).toContainText('Resume')
    await expect(cell(1, 16)).toHaveClass(/playhead/)

    await page.keyboard.press('Control+v')
    expect(await checked(1, 16, 20)).toBe('x.x.')
    expect(await checked(2, 16, 20)).toBe('.x..')
    // The pasted block is now the selection; the original and the cell outside it are untouched.
    await expect(page.locator('.cell.selected')).toHaveCount(8)
    await expect(cell(1, 16)).toHaveClass(/selected/)
    expect(await checked(1, 0, 4)).toBe('x.x.')
    await expect(cell(2, 5)).toHaveAttribute('aria-checked', 'true')

    // A bar number works the same way; the Paste button pastes there too, over what the cells held.
    await cell(1, 33).click()
    await page.getByTestId('bar-label-2').click({ position: { x: 3, y: 5 } })
    await expect(page.getByTestId('section-readout')).toContainText('A · bar 3 · beat 1')
    await page.getByTestId('paste').click()
    expect(await checked(1, 32, 36)).toBe('x.x.')
    expect(await checked(2, 32, 36)).toBe('.x..')

    // Delete clears the selected block, and the edit survives a reload.
    await page.keyboard.press('Delete')
    expect(await checked(1, 32, 36)).toBe('....')
    expect(await checked(2, 32, 36)).toBe('....')
    await expect(page.getByTestId('autosave-status')).toHaveAttribute('data-save-state', 'saved')
    await page.reload()
    expect(await checked(1, 16, 20)).toBe('x.x.')
    expect(await checked(2, 16, 20)).toBe('.x..')
    expect(await checked(1, 32, 36)).toBe('....')
  })

  test('right-click divides a cell, or every gate of the selected block, and plays the divided gates', async ({
    midiPage: page,
  }) => {
    const cell = (c: number, s: number) => page.getByTestId(`cell-${c}-0-${s}`)
    const menu = page.getByTestId('divide-menu')

    // Right-click on an empty cell turns it on, divided three ways.
    await cell(0, 4).click({ button: 'right' })
    await expect(menu).toBeVisible()
    await expect(page.getByTestId('divide-title')).toContainText('Out 1, A step 5')
    await page.getByTestId('divide-3').click()
    await expect(menu).toBeHidden()
    await expect(cell(0, 4)).toHaveAttribute('aria-checked', 'true')
    await expect(cell(0, 4)).toHaveAttribute('data-division', '3')
    await expect(cell(0, 4)).toHaveClass(/divided/)

    // Two gates on channel 1, a block selected around them, and the menu opened on an empty cell inside it.
    await cell(1, 0).click()
    await cell(1, 2).click()
    const start = (await cell(1, 0).boundingBox())!
    const end = (await cell(1, 3).boundingBox())!
    await page.keyboard.down('Shift')
    await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2)
    await page.mouse.down()
    await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 4 })
    await page.mouse.up()
    await page.keyboard.up('Shift')
    await expect(page.getByTestId('selection-size')).toHaveText('1 track × 4 steps selected')
    await cell(1, 1).click({ button: 'right' })
    await expect(page.getByTestId('divide-title')).toContainText('selected block')
    await expect(page.getByTestId('divide-1')).toHaveAttribute('aria-checked', 'true')
    // The keyboard works inside the menu: a digit picks the division outright.
    await page.keyboard.press('2')
    await expect(menu).toBeHidden()
    await expect(cell(1, 0)).toHaveAttribute('data-division', '2')
    await expect(cell(1, 2)).toHaveAttribute('data-division', '2')
    await expect(cell(1, 1)).toHaveAttribute('aria-checked', 'false')
    await expect(cell(1, 3)).toHaveAttribute('aria-checked', 'false')
    // Escape closes the menu without a choice.
    await cell(0, 4).click({ button: 'right' })
    await expect(menu).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(menu).toBeHidden()
    await expect(cell(0, 4)).toHaveAttribute('data-division', '3')

    // Saved with the song.
    await expect(page.getByTestId('autosave-status')).toHaveAttribute('data-save-state', 'saved')
    const stored = await storedSong(page)
    const ids = stored.channels!.map((c) => c.id)
    expect(stored.sections?.[0]?.divisions).toEqual({ [ids[0]!]: { 4: 3 }, [ids[1]!]: { 0: 2, 2: 2 } })
    await page.reload()
    await expect(cell(0, 4)).toHaveAttribute('data-division', '3')
    await expect(cell(1, 2)).toHaveAttribute('data-division', '2')

    // Played, step 5 of channel 1 (at 500 ms) is three 41.67 ms gates on note 36 instead of one.
    await enableMidi(page)
    await page.getByTestId('play').click()
    const noteOns = (log: MidiLogEntry[]) => log.filter((e) => e.data[0] === 0x90 && e.data[1] === 36)
    await expect.poll(async () => noteOns(await midiLog(page)).length, { timeout: 5000 }).toBeGreaterThanOrEqual(3)
    await page.getByTestId('stop').click()
    const ons = noteOns(await midiLog(page))
    const t0 = ons[0]!.timestamp!
    expect(ons[1]!.timestamp! - t0).toBeCloseTo(41.67, -1)
    expect(ons[2]!.timestamp! - t0).toBeCloseTo(83.33, -1)
    const offs = (await midiLog(page)).filter((e) => e.data[0] === 0x80 && e.data[1] === 36)
    expect(offs[0]!.timestamp! - t0).toBeCloseTo(41.67 - 2, -1)
  })

  test('cuts the bars between the loop points out of the song and inserts them at the cursor', async ({
    midiPage: page,
  }) => {
    const cell = (c: number, s: number) => page.getByTestId(`cell-${c}-0-${s}`)
    const checked = async (c: number, from: number, to: number) => {
      const out: string[] = []
      for (let s = from; s < to; s++) out.push((await cell(c, s).getAttribute('aria-checked')) ?? '')
      return out.map((v) => (v === 'true' ? 'x' : '.')).join('')
    }
    // A gate at the start of each bar on track 1, and one in bar 2 on track 2.
    for (const s of [0, 16, 32, 48]) await cell(0, s).click()
    await cell(1, 20).click()

    // Drag across bars 2 and 3 on the loop strip: they are the selected bars.
    const from = (await page.getByTestId('loop-bar-1').boundingBox())!
    const to = (await page.getByTestId('loop-bar-2').boundingBox())!
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
    await page.mouse.down()
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 6 })
    await page.mouse.up()
    await expect(page.getByTestId('bar-selection-size')).toHaveText('2 bars selected')
    await expect(page.getByTestId('paste-bars')).toHaveCount(0)

    // Cut takes them out: the song is two bars shorter, bar 4 has moved up to bar 2, the points are gone.
    await page.getByTestId('cut-bars').click()
    await expect(page.locator('.bar-label')).toHaveCount(2)
    await expect(page.getByTestId('channel-count')).toContainText('32 steps')
    expect(await checked(0, 0, 32)).toBe('x...............x...............')
    expect(await checked(1, 0, 32)).toBe('................................')
    await expect(page.getByTestId('loop-range')).toHaveCount(0)
    await expect(page.getByTestId('bar-selection')).toHaveCount(0)
    const paste = page.getByTestId('paste-bars')
    await expect(paste).toHaveAttribute('title', /2 cut or copied bars in front of the bar the cursor is in: A bar 1/)

    // The cursor is at the start: Ctrl+Shift+V puts the bars back in front of bar 1, and they become the loop points.
    await page.keyboard.press('Control+Shift+v')
    await expect(page.locator('.bar-label')).toHaveCount(4)
    expect(await checked(0, 0, 64)).toBe('x...............x...............x...............x...............')
    expect(await checked(1, 0, 64)).toBe('....x...........................................................')
    await expect(page.getByTestId('loop-range')).toContainText('bars 1–2')
    await expect(page.getByTestId('bar-selection-size')).toHaveText('2 bars selected')

    // Shift+Delete takes the selected bars out without copying them; the edit survives a reload.
    await page.keyboard.press('Shift+Delete')
    await expect(page.locator('.bar-label')).toHaveCount(2)
    expect(await checked(0, 0, 32)).toBe('x...............x...............')
    await expect(page.getByTestId('autosave-status')).toHaveAttribute('data-save-state', 'saved')
    await page.reload()
    await expect(page.locator('.bar-label')).toHaveCount(2)
    expect(await checked(0, 0, 32)).toBe('x...............x...............')
    await expect(page.getByTestId('loop-range')).toHaveCount(0)
  })

  test('autosaves every kind of edit, including settings and sections', async ({ midiPage: page }) => {
    const stored = () => storedSong(page)
    await page.getByTestId('song-name').fill('Everything')
    await expect(page.getByTestId('autosave-status')).toHaveAttribute('data-save-state', 'saved')
    await expect.poll(async () => (await stored()).name).toBe('Everything')

    await page.getByTestId('velocity').fill('77')
    await page.getByTestId('velocity').press('Tab')
    await expect.poll(async () => (await stored()).settings?.velocity).toBe(77)

    await page.getByTestId('add-section').click()
    await expect.poll(async () => (await stored()).sections?.length).toBe(2)

    await page.getByTestId('cell-5-1-2').click()
    await expect.poll(async () => (await stored()).sections?.[1]?.steps).toEqual({
      [(await stored()).channels![5]!.id]: [2],
    })
  })

  test('supports up to 62 channels', async ({ midiPage: page }) => {
    const add = page.getByTestId('add-channel')
    for (let i = 8; i < 62; i++) await add.click()
    await expect(page.getByTestId('channel-count')).toContainText('62 / 62 channels')
    await expect(add).toBeDisabled()
    await expect(page.getByTestId('channel-output').last()).toHaveValue('62')
  })
})

test.describe('playback', () => {
  test('sends gates for drawn steps to the selected interface and silences on stop', async ({ midiPage: page }) => {
    await enableMidi(page)
    await page.getByTestId('cell-0-0-0').click()
    await page.getByTestId('cell-2-0-4').click()
    await page.getByTestId('play').click()
    await expect(page.getByTestId('play')).toContainText('Pause')
    await expect(page.getByTestId('section-readout')).toContainText('A · bar 1')

    // Wait until a full quarter note of the clock (16 pulses) plus the start of the next has gone out, and the
    // second step's gate (which ends at 623 ms) has been handed over too.
    const clockOns = (log: MidiLogEntry[]) => log.filter((e) => e.data[0] === 0x90 && e.data[1] === 98)
    await expect
      .poll(
        async () => {
          const log = await midiLog(page)
          return clockOns(log).length >= 17 && log.filter((e) => e.data[1] !== 98).length >= 5
        },
        { timeout: 5000 },
      )
      .toBe(true)
    const log = await midiLog(page)
    expect(log.every((e) => e.port === 'conway')).toBe(true)
    // The play gate (note 99) goes high before the first step. The clock is checked separately below.
    const gates = log.filter((e) => e.data[1] !== 98)
    const first = gates.slice(0, 5).map((e) => e.data)
    expect(first).toEqual([
      [0x90, 99, 100],
      [0x90, 36, 100],
      [0x80, 36, 0],
      [0x90, 38, 100],
      [0x80, 38, 0],
    ])
    expect(gates[1]!.timestamp).toBeDefined()
    expect(gates[3]!.timestamp! - gates[1]!.timestamp!).toBeCloseTo(500, -1)

    // The x16 clock (note 98) pulses 16 times per 500 ms quarter note, each pulse followed by its note-off.
    const clock = log.filter((e) => e.data[1] === 98)
    expect(clock[0]!.data).toEqual([0x90, 98, 100])
    expect(clock[1]!.data).toEqual([0x80, 98, 0])
    const ons = clockOns(log)
    const t0 = ons[0]!.timestamp!
    expect(t0).toBeCloseTo(gates[1]!.timestamp!, 1)
    expect(ons.filter((e) => e.timestamp! < t0 + 499).length).toBe(16)
    expect(ons[1]!.timestamp! - t0).toBeCloseTo(31.25, 1)
    expect(ons[16]!.timestamp! - t0).toBeCloseTo(500, 1)

    await page.getByTestId('stop').click()
    await expect(page.getByTestId('play')).toContainText('Play')
    await expect(page.getByTestId('position')).toHaveText('0:00')
    // Stopping releases the play gate.
    expect((await midiLog(page)).at(-1)!.data).toEqual([0x80, 99, 0])
  })

  test('swings the off-steps late and keeps the clock straight', async ({ midiPage: page }) => {
    await enableMidi(page)
    const row = page.getByTestId('sections-table').locator('tbody tr').first()
    await expect(row.getByTestId('swing-inherited')).toContainText('50')
    await row.getByTestId('section-swing').fill('75')
    await row.getByTestId('section-swing').press('Tab')
    await expect(row.getByTestId('swing-inherited')).toHaveCount(0)
    // Step 0 on channel 1, step 1 on channel 2: at 120 BPM a sixteenth is 125 ms, so with 75 %
    // swing step 1 starts 187.5 ms in and step 0's gate holds on until then.
    await page.getByTestId('cell-0-0-0').click()
    await page.getByTestId('cell-1-0-1').click()
    await page.getByTestId('play').click()
    await expect(page.getByTestId('play')).toContainText('Pause')

    const gates = (log: MidiLogEntry[]) => log.filter((e) => e.data[1] === 36 || e.data[1] === 37)
    await expect.poll(async () => gates(await midiLog(page)).length, { timeout: 5000 }).toBeGreaterThanOrEqual(4)
    const log = await midiLog(page)
    const [on0, off0, on1, off1] = gates(log)
    expect([on0!.data, off0!.data, on1!.data, off1!.data]).toEqual([
      [0x90, 36, 100],
      [0x80, 36, 0],
      [0x90, 37, 100],
      [0x80, 37, 0],
    ])
    const t0 = on0!.timestamp!
    expect(off0!.timestamp! - t0).toBeCloseTo(187.5 - 2, 0)
    expect(on1!.timestamp! - t0).toBeCloseTo(187.5, 0)
    expect(off1!.timestamp! - t0).toBeCloseTo(250 - 2, 0)
    // The clock is untouched: still one pulse every 31.25 ms.
    const clockOns = log.filter((e) => e.data[0] === 0x90 && e.data[1] === 98)
    expect(clockOns[1]!.timestamp! - clockOns[0]!.timestamp!).toBeCloseTo(31.25, 1)
    expect(clockOns[2]!.timestamp! - clockOns[0]!.timestamp!).toBeCloseTo(62.5, 1)

    await page.getByTestId('stop').click()
    // The swing is saved with the song.
    await expect.poll(async () => (await storedSong(page)).sections?.[0]?.swing).toBe(75)
  })

  test('pauses where the cursor is, resumes from there and resets to the start', async ({ midiPage: page }) => {
    await enableMidi(page)
    await page.getByTestId('cell-0-0-0').click()
    await page.getByTestId('play').click()
    await expect(page.getByTestId('play')).toContainText('Pause')
    await expect.poll(async () => (await midiLog(page)).length, { timeout: 5000 }).toBeGreaterThanOrEqual(3)
    await expect.poll(() => page.getByTestId('position').textContent()).not.toBe('0:00')

    await page.getByTestId('play').click()
    await expect(page.getByTestId('play')).toContainText('Resume')
    const paused = await page.getByTestId('position').textContent()
    expect(paused).not.toBe('0:00')
    // Pausing drops the play gate; the cursor and the section readout stay put.
    expect((await midiLog(page)).at(-1)!.data).toEqual([0x80, 99, 0])
    await expect(page.getByTestId('section-readout')).toContainText(/A · bar \d+ · beat \d+/)
    await page.waitForTimeout(300)
    expect(await page.getByTestId('position').textContent()).toBe(paused)

    await page.getByTestId('play').click()
    await expect(page.getByTestId('play')).toContainText('Pause')
    // Resuming raises the gate again without replaying the first step.
    const resumed = await midiLog(page)
    const gateOff = resumed.map((e) => e.data.join()).lastIndexOf([0x80, 99, 0].join())
    const sinceResume = resumed.slice(gateOff + 1).map((e) => e.data)
    expect(sinceResume[0]).toEqual([0x90, 99, 100])
    expect(sinceResume.some((d) => d[0] === 0x90 && d[1] === 36)).toBe(false)

    await page.getByTestId('reset').click()
    await expect(page.getByTestId('play')).toContainText('Pause')
    await expect.poll(async () => (await midiLog(page)).some((m, i) => i > 3 && m.data[1] === 36 && m.data[0] === 0x90)).toBe(true)

    // Let the cursor move off the start (the restart is anchored after the events already queued).
    await page.waitForTimeout(300)
    await page.getByTestId('play').click()
    await expect(page.getByTestId('play')).toContainText('Resume')
    await page.getByTestId('reset').click()
    await expect(page.getByTestId('play')).toContainText('Play')
    await expect(page.getByTestId('position')).toHaveText('0:00')
    await expect(page.getByTestId('section-readout')).toHaveText('—')
  })

  test('loops between loop points set on the loop strip and remembers them', async ({ midiPage: page }) => {
    await enableMidi(page)
    // Gates at the start of bars 1, 2 and 3 (0 s, 2 s and 4 s).
    await page.getByTestId('cell-0-0-0').click()
    await page.getByTestId('cell-0-0-16').click()
    await page.getByTestId('cell-0-0-32').click()

    // Drag across bars 2 and 3 on the loop strip.
    const from = (await page.getByTestId('loop-bar-1').boundingBox())!
    const to = (await page.getByTestId('loop-bar-2').boundingBox())!
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
    await page.mouse.down()
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 6 })
    await page.mouse.up()
    await expect(page.getByTestId('loop-range')).toContainText('bars 2–3 · 0:02–0:06')
    await expect(page.getByTestId('loop-bar-1')).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByTestId('loop-bar-2')).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByTestId('loop-bar-0')).toHaveAttribute('aria-pressed', 'false')
    // The cursor waits at the loop start, and the points survive a reload.
    await expect(page.getByTestId('position')).toHaveText('0:02')
    await expect(page.getByTestId('autosave-status')).toHaveAttribute('data-save-state', 'saved')
    await page.reload()
    await expect(page.getByTestId('loop-range')).toContainText('bars 2–3')
    await enableMidi(page)

    await page.getByTestId('play').click()
    await expect(page.getByTestId('section-readout')).toContainText('A · bar 2')
    const gateOns = (log: MidiLogEntry[]) => log.filter((e) => e.data[0] === 0x90 && e.data[1] === 36)
    // Bar 2's gate, bar 3's gate 2 s later, then bar 2's again after the wrap at 4 s.
    await expect.poll(async () => gateOns(await midiLog(page)).length, { timeout: 8000 }).toBeGreaterThanOrEqual(3)
    const log = await midiLog(page)
    const gates = log.filter((e) => e.data[1] !== 98)
    expect(gates[0]!.data).toEqual([0x90, 99, 100])
    expect(gates[1]!.data).toEqual([0x90, 36, 100])
    const ons = gateOns(log)
    expect(ons[1]!.timestamp! - ons[0]!.timestamp!).toBeCloseTo(2000, -2)
    expect(ons[2]!.timestamp! - ons[1]!.timestamp!).toBeCloseTo(2000, -2)
    await expect(page.getByTestId('section-readout')).not.toContainText('bar 4')

    await page.getByTestId('stop').click()
    await expect(page.getByTestId('position')).toHaveText('0:02')
    await page.getByTestId('loop-range-clear').click()
    await expect(page.getByTestId('loop-range')).toHaveCount(0)
    await expect(page.getByTestId('position')).toHaveText('0:00')
    await expect(page.getByTestId('loop-bar-1')).toHaveAttribute('aria-pressed', 'false')
  })

  test('solo plays only the soloed channels and marks the rest as muted', async ({ midiPage: page }) => {
    await enableMidi(page)
    await page.getByTestId('cell-0-0-0').click()
    await page.getByTestId('cell-1-0-0').click()
    await page.getByTestId('cell-2-0-0').click()

    const solo = (i: number) => page.getByTestId(`channel-header-${i}`).getByTestId('channel-solo')
    const mute = (i: number) => page.getByTestId(`channel-header-${i}`).getByTestId('channel-mute')

    await solo(1).click()
    await expect(solo(1)).toHaveAttribute('aria-pressed', 'true')
    await expect(mute(0)).toHaveAttribute('title', 'Muted by solo')
    await expect(mute(2)).toHaveAttribute('title', 'Muted by solo')
    await expect(mute(1)).toHaveAttribute('title', 'Mute')

    // A second solo joins the first: its implied mute is lifted.
    await solo(2).click()
    await expect(mute(2)).toHaveAttribute('title', 'Mute')
    await expect(mute(0)).toHaveAttribute('title', 'Muted by solo')

    await page.getByTestId('play').click()
    await expect.poll(async () => (await midiLog(page)).length, { timeout: 5000 }).toBeGreaterThanOrEqual(2)
    await page.getByTestId('play').click()
    const notesOn = (await midiLog(page)).filter((e) => e.data[0] === 0x90).map((e) => e.data[1])
    expect(notesOn).toContain(37)
    expect(notesOn).toContain(38)
    expect(notesOn).not.toContain(36)
  })

  test('space toggles playback and panic sends note-offs for all outputs', async ({ midiPage: page }) => {
    await enableMidi(page)
    await page.locator('body').click({ position: { x: 5, y: 5 } })
    await page.keyboard.press('Space')
    await expect(page.getByTestId('play')).toContainText('Pause')
    expect((await midiLog(page))[0]!.data).toEqual([0x90, 99, 100])
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('play')).toContainText('Play')
    const log = await midiLog(page)
    // Stop releases the play gate, then panic floods all 62 outputs, the clock and the play gate.
    const flood = log.slice(-65).map((e) => e.data)
    expect(log.at(-66)!.data).toEqual([0x80, 99, 0])
    expect(flood[0]).toEqual([0x80, 36, 0])
    expect(flood[61]).toEqual([0x80, 97, 0])
    expect(flood[62]).toEqual([0x80, 98, 0])
    expect(flood[63]).toEqual([0x80, 99, 0])
    expect(flood[64]).toEqual([0xb0, 123, 0])
  })

  test('pulses the global reset note on stop but not on pause', async ({ midiPage: page }) => {
    await enableMidi(page)
    await page.getByTestId('global-reset-note').fill('97')
    await page.getByTestId('global-reset-note').press('Tab')
    const resets = async () => (await midiLog(page)).filter((m) => m.data[1] === 97).map((m) => m.data)
    await page.getByTestId('play').click()
    await page.getByTestId('play').click()
    await expect(page.getByTestId('play')).toHaveAttribute('aria-pressed', 'false')
    expect(await resets()).toEqual([])
    await page.getByTestId('stop').click()
    expect(await resets()).toEqual([[0x90, 97, 100], [0x80, 97, 0]])
  })

  test('uses the configured MIDI channel, base note and play gate note', async ({ midiPage: page }) => {
    await enableMidi(page)
    await page.getByTestId('midi-channel').fill('5')
    await page.getByTestId('midi-channel').press('Tab')
    await page.getByTestId('base-note').fill('60')
    await page.getByTestId('base-note').press('Tab')
    await page.getByTestId('play-gate-note').fill('100')
    await page.getByTestId('play-gate-note').press('Tab')
    await page.getByTestId('cell-3-0-0').click()
    await page.getByTestId('play').click()
    await expect.poll(async () => (await midiLog(page)).length).toBeGreaterThanOrEqual(3)
    const log = await midiLog(page)
    expect(log[0]!.data).toEqual([0x94, 100, 100])
    expect(log[1]!.data).toEqual([0x94, 63, 100])
    // The clock ignores the base note and uses the configured channel.
    expect(log[2]!.data).toEqual([0x94, 98, 100])
    await page.getByTestId('stop').click()
    expect((await midiLog(page)).at(-1)!.data).toEqual([0x84, 100, 0])
  })
})

test.describe('song files', () => {
  test('exports and re-imports JSON', async ({ midiPage: page }) => {
    await page.getByTestId('song-name').fill('Round Trip')
    await page.getByTestId('cell-0-0-2').click()
    const downloadPromise = page.waitForEvent('download')
    await page.getByTestId('export-song').click()
    const download = await downloadPromise
    expect(download.suggestedFilename()).toBe('round-trip.conway-seq.json')
    const path = await download.path()
    if (!path) throw new Error('download has no path')

    page.on('dialog', (d) => d.accept())
    await page.getByTestId('new-song').click()
    await expect(page.getByTestId('song-name')).toHaveValue('Untitled')
    await expect(page.getByTestId('cell-0-0-2')).toHaveAttribute('aria-checked', 'false')

    await page.getByTestId('import-file').setInputFiles(path)
    await expect(page.getByTestId('song-name')).toHaveValue('Round Trip')
    await expect(page.getByTestId('cell-0-0-2')).toHaveAttribute('aria-checked', 'true')
    await expect(page.getByTestId('io-message')).toContainText('Loaded "Round Trip"')
  })

  test('rejects a broken file without losing the current song', async ({ midiPage: page }) => {
    await page.getByTestId('song-name').fill('Keep me')
    await page.getByTestId('import-file').setInputFiles({
      name: 'bad.json',
      mimeType: 'application/json',
      buffer: Buffer.from('{"channels": "nope"}'),
    })
    await expect(page.getByTestId('io-error')).toContainText('channels')
    await expect(page.getByTestId('song-name')).toHaveValue('Keep me')
  })
})
