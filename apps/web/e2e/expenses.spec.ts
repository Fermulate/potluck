import { fetchFxRate } from '@potluck/api'
import { convert } from '@potluck/core'
import { formatMoney, t } from '@potluck/i18n'
import type { Locator, Page } from '@playwright/test'
import { addEqualExpense, groupWith, type TestGroup } from './support/api'
import { expect, test, unique, type TestUser } from './support/fixtures'

const usd = (cents: number) => formatMoney(cents, 'USD')

async function startExpense(page: Page, group: TestGroup, amount: string, description: string) {
  await page.goto(`/new/expense?groupId=${group.id}`)
  await page.getByRole('textbox', { name: t('expenses.fields.amount') }).fill(amount)
  await page.getByRole('textbox', { name: t('expenses.fields.description') }).fill(description)
}

async function saveAndOpen(page: Page, group: TestGroup, description: string) {
  await page.getByRole('button', { name: t('expenses.form.save') }).click()
  await expect(page).toHaveURL(new RegExp(`/groups/${group.id}$`))
  await page.getByRole('link', { name: new RegExp(description) }).click()
  await expect(page.getByRole('heading', { level: 1, name: description })).toBeVisible()
}

/** Each person's line on the expense detail page. */
async function expectShares(page: Page, payer: TestUser, shares: [TestUser, number][]) {
  const total = shares.reduce((sum, [, cents]) => sum + cents, 0)
  for (const [user, cents] of shares) {
    if (user.id === payer.id) {
      // The payer's own line reads "You".
      const line = t('expenses.detail.paidAndShare', { paid: usd(total), share: usd(cents) })
      await expect(page.getByRole('listitem').filter({ hasText: line })).toHaveCount(1)
    } else {
      // By item, the items card names people too; the split line is the one with "owes".
      const row = page
        .getByRole('listitem')
        .filter({ hasText: user.name })
        .filter({ hasText: t('expenses.detail.owes', { amount: usd(cents) }) })
      await expect(row).toHaveCount(1)
    }
  }
}

async function threePeople(newUser: (o?: { name?: string }) => Promise<TestUser>) {
  const [me, ben, cleo] = await Promise.all([
    newUser({ name: unique('Ava') }),
    newUser({ name: unique('Ben') }),
    newUser({ name: unique('Cleo') }),
  ])
  const group = await groupWith(me, [ben, cleo])
  return { me, ben, cleo, group }
}

test.describe('expenses', () => {
  test('equal split, then edit the amount', async ({ newUser, openAs }) => {
    const { me, ben, cleo, group } = await threePeople(newUser)
    const page = await openAs(me)
    const description = unique('Groceries')

    await startExpense(page, group, '90', description)
    await page.getByRole('radio', { name: t('splitTypes.equal.short') }).click()
    await saveAndOpen(page, group, description)
    await expectShares(page, me, [
      [me, 3000],
      [ben, 3000],
      [cleo, 3000],
    ])

    await page.getByRole('link', { name: t('common.edit') }).click()
    await expect(page.getByRole('heading', { name: t('expenses.form.editTitle') })).toBeVisible()
    await page.getByRole('textbox', { name: t('expenses.fields.amount') }).fill('120')
    await page.getByRole('button', { name: t('expenses.form.saveChanges') }).click()
    await expect(page.getByRole('heading', { level: 1, name: description })).toBeVisible()
    await expectShares(page, me, [
      [me, 4000],
      [ben, 4000],
      [cleo, 4000],
    ])
  })

  test('exact amounts', async ({ newUser, openAs }) => {
    const { me, ben, cleo, group } = await threePeople(newUser)
    const page = await openAs(me)
    const description = unique('Tickets')

    await startExpense(page, group, '100', description)
    await page.getByRole('radio', { name: t('splitTypes.exact.short') }).click()
    const amountOf = (name: string) =>
      page.getByRole('textbox', { name: t('expenses.splitEditor.amountOf', { name }) })
    await amountOf(t('common.you')).fill('50')
    await amountOf(ben.name).fill('30')
    await expect(page.getByText(t('expenses.remaining', { amount: usd(2000) }))).toBeVisible()
    await amountOf(cleo.name).fill('20')
    await expect(page.getByText(t('expenses.allAssigned'))).toBeVisible()
    await saveAndOpen(page, group, description)
    await expectShares(page, me, [
      [me, 5000],
      [ben, 3000],
      [cleo, 2000],
    ])
  })

  test('percentages', async ({ newUser, openAs }) => {
    const { me, ben, cleo, group } = await threePeople(newUser)
    const page = await openAs(me)
    const description = unique('Cabin')

    await startExpense(page, group, '200', description)
    await page.getByRole('radio', { name: t('splitTypes.percent.short') }).click()
    const percentOf = (name: string) =>
      page.getByRole('textbox', { name: t('expenses.splitEditor.percentOf', { name }) })
    // Each typed value stays as typed; nothing rebalances, the status says what is left.
    await percentOf(t('common.you')).fill('50')
    await percentOf(ben.name).fill('30')
    // Cleo still has her third: 113.33% (or .34) until her value is typed.
    const over = t('expenses.percentOver', { percent: '13.3' })
    await expect(page.getByText(over.slice(0, over.indexOf('%')), { exact: false })).toBeVisible()
    await percentOf(cleo.name).fill('20')
    await expect(percentOf(t('common.you'))).toHaveValue('50')
    await expect(percentOf(ben.name)).toHaveValue('30')
    await expect(page.getByText(t('expenses.allAssigned'))).toBeVisible()
    await saveAndOpen(page, group, description)
    await expectShares(page, me, [
      [me, 10000],
      [ben, 6000],
      [cleo, 4000],
    ])
  })

  test('shares', async ({ newUser, openAs }) => {
    const { me, ben, cleo, group } = await threePeople(newUser)
    const page = await openAs(me)
    const description = unique('Gas')

    await startExpense(page, group, '60', description)
    await page.getByRole('radio', { name: t('splitTypes.shares.short') }).click()
    // Everyone starts on one share: Ben goes to two, Cleo to three.
    await page
      .getByRole('button', { name: t('expenses.splitEditor.more', { name: ben.name }) })
      .click()
    const cleoMore = page.getByRole('button', {
      name: t('expenses.splitEditor.more', { name: cleo.name }),
    })
    await cleoMore.click()
    await cleoMore.click()
    await expect(
      page.getByRole('status', { name: t('expenses.splitEditor.sharesOf', { name: cleo.name }) }),
    ).toHaveText('3')
    await saveAndOpen(page, group, description)
    await expectShares(page, me, [
      [me, 1000],
      [ben, 2000],
      [cleo, 3000],
    ])
  })

  test('itemized bill', async ({ newUser, openAs }) => {
    const { me, ben, cleo, group } = await threePeople(newUser)
    const page = await openAs(me)
    const description = unique('Dim sum')

    await page.goto(`/new/expense?groupId=${group.id}`)
    await page.getByRole('textbox', { name: t('expenses.fields.description') }).fill(description)
    await page.getByRole('radio', { name: t('splitTypes.itemized.short') }).click()

    // Dumplings for Ben only.
    await page
      .getByRole('textbox', { name: t('expenses.itemized.itemName'), exact: true })
      .fill('Dumplings')
    await page
      .getByRole('textbox', { name: `${t('expenses.itemized.itemAmount')}, Dumplings` })
      .fill('30')
    const dumplings = page.getByRole('group', {
      name: t('expenses.itemizedEditor.assign', { item: 'Dumplings' }),
    })
    await dumplings.getByRole('button', { name: t('common.you') }).click()
    await dumplings.getByRole('button', { name: cleo.name }).click()

    // Noodles shared by me and Cleo.
    await page.getByRole('button', { name: t('expenses.itemized.addItem') }).click()
    await page
      .getByRole('textbox', { name: t('expenses.itemized.itemName'), exact: true })
      .last()
      .fill('Noodles')
    await page
      .getByRole('textbox', { name: `${t('expenses.itemized.itemAmount')}, Noodles` })
      .fill('20')
    const noodles = page.getByRole('group', {
      name: t('expenses.itemizedEditor.assign', { item: 'Noodles' }),
    })
    await noodles.getByRole('button', { name: ben.name }).click()

    await saveAndOpen(page, group, description)
    await expectShares(page, me, [
      [me, 1000],
      [ben, 3000],
      [cleo, 1000],
    ])
  })

  test('delete with undo', async ({ newUser, openAs }) => {
    const { me, ben, cleo, group } = await threePeople(newUser)
    const description = unique('Firewood')
    await addEqualExpense(me, group, [me, ben, cleo], 4500, description)
    const page = await openAs(me)

    await page.goto(`/groups/${group.id}`)
    await page.getByRole('link', { name: new RegExp(description) }).click()
    await page.getByRole('button', { name: t('common.delete') }).click()
    await page
      .getByRole('dialog', { name: t('common.delete') })
      .getByRole('button', { name: t('common.delete') })
      .click()

    const toast = page.getByText(t('expenses.deleted'))
    await expect(toast).toBeVisible()
    await page.getByRole('button', { name: t('common.undo') }).click()
    await expect(page.getByText(t('expenses.restored'))).toBeVisible()

    await page.goto(`/groups/${group.id}`)
    await expect(page.getByRole('link', { name: new RegExp(description) })).toBeVisible()
  })

  test('a euro expense in a dollar group shows what it comes to', async ({ newUser, openAs }) => {
    const { me, ben, cleo, group } = await threePeople(newUser)
    const page = await openAs(me)
    const description = unique('Museum')
    const today = new Date().toISOString().slice(0, 10)
    const quote = await fetchFxRate(me.client, 'EUR', 'USD', today)
    expect(quote, 'global setup seeds an EUR to USD rate').not.toBeNull()
    const converted = usd(convert(5000, quote!.rate, { from: 'EUR', to: 'USD' }))

    await startExpense(page, group, '50', description)
    await page.getByRole('button', { name: `${t('expenses.fields.currency')}, USD` }).click()
    const picker = page.getByRole('dialog', { name: t('expenses.currencyPicker.title') })
    await picker.getByRole('button', { name: /^EUR/ }).click()
    await expect(page.getByText(converted).first()).toBeVisible()

    await saveAndOpen(page, group, description)
    await expect(
      page.getByText(
        t('expenses.detail.converted', {
          amount: converted,
          currency: 'USD',
          // The quote is decimal text (1.100000000000); the detail page shows it trimmed.
          rate: String(Number(quote!.rate)),
        }),
      ),
    ).toBeVisible()
    // Shares stay in the currency the bill was paid in: 50 EUR three ways.
    const share = new RegExp(`${formatMoney(1666, 'EUR')}|${formatMoney(1667, 'EUR')}`)
    for (const person of [ben, cleo]) {
      await expect(page.getByRole('listitem').filter({ hasText: person.name })).toContainText(share)
    }
  })

  test('a large amount is shown whole in every list that names who paid', async ({
    newUser,
    openAs,
  }) => {
    const [me, payer] = await Promise.all([newUser(), newUser({ name: 'Christopher Lee' })])
    const group = await groupWith(me, [payer])
    const rent = unique('Rent')
    await addEqualExpense(payer, group, [me, payer], 123456789, rent, { recurrence: 'monthly' })
    const paid = t('expenses.paidSummary', { name: 'Christopher', amount: '$1,234,567.89' })
    const page = await openAs(me)
    const expectWhole = async (row: Locator) => {
      const line = row.getByText(paid)
      await expect(line).toBeVisible()
      expect(await line.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    }

    await page.goto(`/groups/${group.id}`)
    await expectWhole(page.getByRole('link', { name: new RegExp(`^${rent}`) }))

    // The same words in the repeating list, which names the schedule first.
    await page.getByRole('button', { name: new RegExp(t('expenses.recurring.title')) }).click()
    await expectWhole(
      page.getByRole('link', { name: new RegExp(t('expenses.recurring.every.monthly')) }),
    )

    await page.goto(`/search?q=${rent}`)
    await expectWhole(page.getByRole('link', { name: new RegExp(rent) }))
  })
})
