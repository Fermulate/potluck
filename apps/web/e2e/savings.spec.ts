import { fetchGroupSavings, setSavingsProgress } from '@potluck/api'
import { firstName } from '@potluck/core'
import { formatMoney, t } from '@potluck/i18n'
import { groupWith, pollIn } from './support/api'
import { expect, test, unique } from './support/fixtures'

const usd = (cents: number) => formatMoney(cents, 'USD')
const of = (saved: number, share: number) =>
  t('savings.people.amount', { saved: usd(saved), share: usd(share) })

test('save up for a plan: hidden progress, an update with undo, then open to everyone', async ({
  newUser,
  openAs,
}) => {
  const [ava, ben, cleo] = await Promise.all([
    newUser({ name: unique('Ava') }),
    newUser({ name: unique('Ben') }),
    newUser({ name: unique('Cleo') }),
  ])
  const group = await groupWith(ava, [ben, cleo])
  const plan = await pollIn(ava, group)
  const change = (part: string) => `${t('savings.form.change')}: ${part}`

  // Ava starts a goal from the plan: $300 in all, progress for organizers only.
  const organizer = await openAs(ava)
  await organizer.goto(`/plans/${plan.id}`)
  await organizer.getByRole('button', { name: t('savings.startPlan') }).click()
  const form = organizer.getByRole('dialog', { name: t('savings.form.createTitle') })
  const target = form.getByRole('textbox', { name: t('savings.form.targetLabel') })
  await expect(target).toBeFocused()
  // A long amount shrinks next to its currency instead of pushing it out of the sheet.
  await target.fill('12345.67')
  const chip = form.getByRole('button', { name: new RegExp(t('savings.form.currencyLabel')) })
  const label = await form.getByText(t('savings.form.targetLabel')).boundingBox()
  expect((await chip.boundingBox())!.x).toBeGreaterThan(label!.x)
  await target.fill('300')
  await form.getByRole('button', { name: change(t('savings.form.visibility')) }).click()
  for (const setting of [t('savings.form.peopleSetting'), t('savings.form.totalSetting')]) {
    await form
      .getByRole('radiogroup', { name: setting })
      .getByRole('radio', { name: t('savings.form.organizers') })
      .click()
  }
  for (const what of [t('savings.form.previewPeople'), t('savings.form.previewTotal')]) {
    await expect(form.getByText(t('savings.form.previewNot', { what }))).toBeVisible()
  }
  await form.getByRole('button', { name: t('savings.form.create') }).click()
  const mine = organizer.getByRole('region', { name: t('savings.title') })
  await expect(mine.getByText(of(0, 10000)).first()).toBeVisible()
  const goal = (await fetchGroupSavings(ava.client, group.id))[0]!
  await setSavingsProgress(ava.client, goal, 7300)

  // Ben adds $10, told first who sees it, and takes it back.
  const member = await openAs(ben)
  await member.goto(`/plans/${plan.id}`)
  const his = member.getByRole('region', { name: t('savings.title') })
  const update = his.getByRole('button', { name: t('savings.update.action') })
  await update.click()
  const sheet = member.getByRole('dialog', { name: t('savings.update.title') })
  const organizers = `${t('common.youLower')} ${t('common.and')} ${firstName(ava.name)}`
  await expect(sheet.getByText(t('savings.sees.only', { names: organizers }))).toBeVisible()
  await sheet.getByRole('button', { name: t('savings.update.add', { amount: '$10' }) }).click()
  await sheet.getByRole('button', { name: t('common.save') }).click()
  await expect(his.getByText(of(1000, 10000))).toBeVisible()
  await member.getByRole('button', { name: t('common.undo') }).click()
  await expect(his.getByText(of(0, 10000))).toBeVisible()

  // Then the real number, typed.
  await update.click()
  await sheet.getByLabel(t('savings.update.amountLabel')).fill('45')
  await sheet.getByRole('button', { name: t('common.save') }).click()
  await expect(his.getByText(of(4500, 10000))).toBeVisible()

  // Nothing of Ava's or of the total reaches him, on screen or from the server.
  await expect(his.getByRole('progressbar')).toHaveCount(1)
  const seen = (await fetchGroupSavings(ben.client, group.id))[0]!
  expect(seen.saved).toBeNull()
  expect(seen.people.filter((p) => p.saved !== null)).toEqual([
    { userId: ben.id, shareCents: 10000, saved: 4500 },
  ])

  // Ava sees everything. Opening it up asks first, since people already entered numbers.
  await organizer.reload()
  await expect(mine.getByText(of(4500, 10000))).toBeVisible()
  await expect(mine.getByRole('progressbar', { name: t('savings.total.label') })).toHaveAttribute(
    'aria-valuetext',
    t('savings.total.amount', { saved: usd(11800), target: usd(30000) }),
  )
  await mine.getByRole('button', { name: t('savings.edit') }).click()
  const edit = organizer.getByRole('dialog', { name: t('savings.form.editTitle') })
  await edit.getByRole('button', { name: change(t('savings.form.visibility')) }).click()
  for (const setting of [t('savings.form.peopleSetting'), t('savings.form.totalSetting')]) {
    await edit
      .getByRole('radiogroup', { name: setting })
      .getByRole('radio', { name: t('savings.form.everyone') })
      .click()
  }
  await edit.getByRole('button', { name: t('common.save') }).click()
  await organizer
    .getByRole('dialog', { name: t('savings.form.revealTitle') })
    .getByRole('button', { name: t('savings.form.revealAction') })
    .click()
  await expect(mine.getByText(t('savings.visibility.allOpen'))).toBeVisible()

  // Ben's screen opens up without a reload, and follows Ava's next update live.
  await expect(his.getByText(of(7300, 10000))).toBeVisible()
  await setSavingsProgress(ava.client, { ...goal, peopleOpen: true, totalOpen: true }, 10000)
  await expect(his.getByText(of(10000, 10000))).toBeVisible()
  await member.goto('/notifications')
  await expect(
    member.getByText(
      t('notifications.types.savings.visibility_changed.title', { goal: plan.title }),
    ),
  ).toBeVisible()

  // The group's Plans tab links to it.
  await member.goto(`/groups/${group.id}/plans`)
  await member
    .getByRole('link', {
      name: new RegExp(
        `${plan.title}.*${t('savings.total.amount', { saved: '.*', target: '.*' })}`,
      ),
    })
    .click()
  await expect(member).toHaveURL(new RegExp(`/plans/${plan.id}$`))
})

test('a goal for the group in percent, without a plan or any money', async ({
  newUser,
  openAs,
}) => {
  const [ava, ben] = await Promise.all([
    newUser({ name: unique('Ava') }),
    newUser({ name: unique('Ben') }),
  ])
  const group = await groupWith(ava, [ben])
  const name = unique('New sofa')
  const page = await openAs(ava)
  await page.goto(`/groups/${group.id}/plans`)
  await page.getByRole('button', { name: t('savings.startGroup') }).click()
  const form = page.getByRole('dialog', { name: t('savings.form.createTitle') })
  await form.getByLabel(t('savings.form.nameLabel')).fill(name)
  await form.getByRole('radio', { name: t('savings.form.tracks.percent') }).click()
  await form.getByRole('button', { name: t('savings.form.create') }).click()

  const card = page.getByRole('region', { name })
  await expect(card).toBeVisible()
  await expect(card.getByRole('heading', { name })).toBeFocused()
  await card.getByRole('button', { name: t('savings.update.action') }).click()
  const slider = page.getByRole('slider', { name: t('savings.update.percentLabel') })
  await slider.focus()
  for (let i = 0; i < 8; i++) await page.keyboard.press('ArrowRight')
  await page
    .getByRole('dialog')
    .getByRole('button', { name: t('common.save') })
    .click()
  await expect(card.getByText(t('savings.yours.percent', { percent: '40%' }))).toBeVisible()
  await expect(
    card.getByRole('progressbar', { name: t('savings.total.labelNamed', { name }) }),
  ).toHaveAttribute('aria-valuenow', '20')

  // Deleting it brings the quiet button back.
  await card.getByRole('button', { name: t('savings.editNamed', { name }) }).click()
  await page.getByRole('button', { name: t('savings.form.delete') }).click()
  await page
    .getByRole('dialog', { name: t('savings.form.deleteTitle') })
    .getByRole('button', { name: t('savings.form.delete') })
    .click()
  await expect(page.getByRole('button', { name: t('savings.startGroup') })).toBeVisible()
})
