import { setAvailability } from '@potluck/api'
import { t } from '@potluck/i18n'
import type { Locator } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { groupWith, pollIn } from './support/api'
import { expect, test, unique } from './support/fixtures'

test('plan an event: paint times, watch the heatmap, lock it in, RSVP, add to calendar', async ({
  newUser,
  openAs,
}) => {
  const [host, guest] = await Promise.all([
    newUser({ name: unique('Ava') }),
    newUser({ name: unique('Ben') }),
  ])
  const group = await groupWith(host, [guest])
  const title = unique('Picnic')

  // The host creates the plan with the default window (tomorrow onward, 10:00 to 22:00).
  const page = await openAs(host)
  await page.goto(`/new/plan?groupId=${group.id}`)
  await page.getByLabel(t('events.create.titleLabel')).fill(title)
  await page.getByRole('button', { name: t('events.create.submit') }).click()
  await expect(page).toHaveURL(/\/plans\/[0-9a-f-]+$/)
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible()
  const eventId = page.url().split('/').pop()!

  // The guest hears about it once: asked for their times, and nothing else.
  const { data: told } = await guest.client.from('notifications').select('type').like('type', '%.%')
  expect(told?.map((n) => n.type).filter((type) => /^(event|availability)\./.test(type))).toEqual([
    'availability.requested',
  ])

  // The host is free tomorrow 10:00 to 12:00 (UTC, like everyone here).
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)
  const slots = ['10:00', '10:30', '11:00', '11:30'].map((time) => ({
    slot_start: `${tomorrow}T${time}:00Z`,
    level: 'yes' as const,
  }))
  await setAvailability(host.client, eventId, slots)
  await page.reload()
  const heatmap = page.getByRole('grid', {
    name: t('availability.heatGridLabel', { event: title }),
  })
  await expect(heatmap).toBeVisible()
  await expect(heatmap.getByRole('gridcell', { name: /: 1 free, 0 maybe/ })).toHaveCount(4)

  // The guest paints the same two hours with the keyboard.
  const other = await openAs(guest)
  await other.goto(`/plans/${eventId}`)
  const painter = other.getByRole('grid', { name: t('availability.gridLabel', { event: title }) })
  await expect(painter).toBeVisible()
  const first = painter.getByRole('gridcell', { name: /not set/ }).first()
  await first.focus()
  await other.keyboard.press('Space')
  for (let i = 0; i < 3; i++) await other.keyboard.press('Shift+ArrowDown')
  await expect(other.getByText(t('availability.mySlots', { count: 4 }))).toBeVisible()
  await expect(other.getByText(t('availability.savedState'))).toBeVisible()

  // The host's heatmap updates live, without a reload.
  await expect(heatmap.getByRole('gridcell', { name: /: 2 free, 0 maybe/ })).toHaveCount(4)

  // Best time: tomorrow at 10:00, everyone can make it. Lock it in.
  const best = page.getByRole('region', { name: t('bestTime.title') })
  await expect(best.getByText(t('bestTime.everyoneCanMake')).first()).toBeVisible()
  await best.getByRole('button', { name: t('events.lock'), exact: true }).click()
  await page
    .getByRole('dialog', { name: t('events.lockTitle') })
    .getByRole('button', { name: t('events.lock') })
    .click()
  await expect(page.getByText(t('events.locked'))).toBeVisible()

  // Whoever locks it in is going; the guest still has to say.
  const going = { name: t('rsvp.status.going') }
  const rsvp = page.getByRole('radiogroup', { name: t('rsvp.title') })
  await expect(rsvp.getByRole('radio', going)).toBeChecked()
  const reply = other.getByRole('radiogroup', { name: t('rsvp.title') })
  await expect(reply).toBeVisible()
  await expect(reply.getByRole('radio', { checked: true })).toHaveCount(0)
  await reply.getByRole('radio', going).click()
  await expect(reply.getByRole('radio', going)).toBeChecked()

  // The host fixes the title after all. Only the host can, and the guest sees it live.
  await expect(other.getByRole('button', { name: t('events.edit.title') })).toHaveCount(0)
  await page.getByRole('button', { name: t('events.edit.title') }).click()
  const edit = page.getByRole('dialog', { name: t('events.edit.title') })
  const renamed = unique('Brunch')
  await edit.getByLabel(t('events.create.titleLabel')).fill(renamed)
  await edit.getByRole('button', { name: t('common.save') }).click()
  await expect(page.getByRole('heading', { level: 1, name: renamed })).toBeVisible()
  await expect(other.getByRole('heading', { level: 1, name: renamed })).toBeVisible()

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: t('events.addToCalendar') }).click(),
  ])
  expect(download.suggestedFilename()).toMatch(/\.ics$/)
  const ics = await readFile((await download.path())!, 'utf8')
  expect(ics).toContain('BEGIN:VCALENDAR')
  expect(ics).toContain(renamed)
  expect(ics).toContain(`DTSTART:${tomorrow.replaceAll('-', '')}T100000Z`)
})

test('a plan started from Home goes to the group opened last, and stays listed once called off', async ({
  newUser,
  openAs,
}) => {
  const me = await newUser()
  const names = [unique('Alpha'), unique('Zulu')]
  await groupWith(me, [], { name: names[0] })
  const zulu = await groupWith(me, [], { name: names[1] })
  const page = await openAs(me)
  await page.goto(`/groups/${zulu.id}`)
  await expect(page.getByRole('heading', { level: 1, name: zulu.name })).toBeVisible()
  await page.goto('/home')
  await page.getByRole('link', { name: t('timeline.empty.action') }).click()
  await expect(page.getByLabel(t('events.create.groupLabel'))).toHaveText(new RegExp(zulu.name))

  const title = unique('Kayaking')
  await page.getByLabel(t('events.create.titleLabel')).fill(title)
  await page.getByRole('button', { name: t('events.create.submit') }).click()
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible()
  await page
    .getByRole('button', { name: t('events.cancel') })
    .filter({ visible: true })
    .click()
  await page
    .getByRole('dialog', { name: t('events.cancelTitle') })
    .getByRole('button', { name: t('events.cancel') })
    .click()
  await expect(page.getByText(t('events.cancelledBanner'))).toBeVisible()

  for (const path of ['/plans', `/groups/${zulu.id}/plans`]) {
    await page.goto(path)
    await expect(page.getByRole('link', { name: new RegExp(title) })).toContainText(
      t('events.status.cancelled'),
    )
  }
})

test('a one-word group name wraps on the plan page and in Needs you on Home', async ({
  newUser,
  openAs,
}) => {
  const [host, guest] = await Promise.all([newUser(), newUser()])
  // No hyphen: a browser may break a line there.
  const name = `${unique('Supercalifragilistic')}Weekendawaywitheveryonewelike`.replace('-', '')
  const group = await groupWith(host, [guest], { name })
  const plan = await pollIn(host, group)
  const page = await openAs(guest)
  /** Nothing in the element runs past its own edge, and the page does not scroll sideways. */
  const fits = (shown: Locator) =>
    shown.evaluate((el) => {
      const root = document.documentElement
      return el.scrollWidth <= el.clientWidth && root.scrollWidth <= root.clientWidth
    })

  await page.goto(`/plans/${plan.id}`)
  const link = page.getByRole('link', { name })
  await expect(link).toBeVisible()
  expect(await fits(link), 'the group name fits on the plan page').toBe(true)

  await page.goto('/home')
  const card = page.getByRole('paragraph').filter({ hasText: name })
  await expect(card).toBeVisible()
  expect(await fits(card), 'the group name fits in its card on Home').toBe(true)
})
