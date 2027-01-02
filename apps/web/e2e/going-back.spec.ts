import { t } from '@potluck/i18n'
import { addEqualExpense, groupWith } from './support/api'
import { expect, test, unique } from './support/fixtures'

// The browser's back button, which is also Android's back gesture.

test('back closes the open sheet first, and only then the page', async ({ newUser, openAs }) => {
  const [me, ben] = await Promise.all([newUser(), newUser()])
  const group = await groupWith(me, [ben])
  await addEqualExpense(me, group, [me, ben], 2000, unique('Tacos'))
  const page = await openAs(me)
  await page.goto('/groups')
  await page.getByRole('link', { name: new RegExp(group.name) }).click()
  await page.getByRole('button', { name: t('filters.open') }).click()
  const filters = page.getByRole('dialog', { name: t('filters.title') })
  await expect(filters).toBeVisible()

  await page.goBack()
  await expect(filters).toBeHidden()
  await expect(page).toHaveURL(new RegExp(`/groups/${group.id}$`))

  // Forward has nothing to go to, and does not get in the way of the next back.
  await page.goForward()
  await expect(filters).toBeHidden()

  // Closed by hand, a sheet leaves nothing behind for back to trip over.
  await page.getByRole('button', { name: t('filters.open') }).click()
  await filters.getByRole('button', { name: t('filters.done') }).click()
  await expect(filters).toBeHidden()
  await page.goBack()
  await expect(page).toHaveURL(/\/groups$/)
  await expect(page.getByRole('heading', { level: 1, name: t('groups.title') })).toBeVisible()
})

test('an expense with something typed is not lost by going back', async ({ newUser, openAs }) => {
  const me = await newUser()
  const group = await groupWith(me, [await newUser()])
  const page = await openAs(me)
  await page.goto(`/groups/${group.id}`)
  await page
    .getByRole('link', { name: t('empty.expenses.action') })
    .filter({ visible: true })
    .first()
    .click()
  await expect(page).toHaveURL(/\/new\/expense/)
  const description = page.getByLabel(t('expenses.fields.description'))
  const typed = unique('Tacos')
  await description.fill(typed)

  const ask = page.getByRole('dialog', { name: t('expenses.form.discardTitle') })
  await page.goBack()
  await ask.getByRole('button', { name: t('common.keepEditing') }).click()
  await expect(ask).toBeHidden()
  await expect(description).toHaveValue(typed)

  await page.goBack()
  await ask.getByRole('button', { name: t('common.discard') }).click()
  await expect(page).toHaveURL(new RegExp(`/groups/${group.id}$`))
  await expect(page.getByRole('heading', { level: 1, name: group.name })).toBeVisible()
})

test('forward does not bring back a form that has saved', async ({ newUser, openAs }) => {
  const me = await newUser()
  const group = await groupWith(me, [await newUser()])
  const page = await openAs(me)
  await page.goto(`/groups/${group.id}`)
  await page
    .getByRole('link', { name: t('empty.expenses.action') })
    .filter({ visible: true })
    .first()
    .click()
  const description = unique('Tacos')
  await page.getByRole('textbox', { name: t('expenses.fields.amount') }).fill('12,50')
  await page.getByLabel(t('expenses.fields.description')).fill(description)
  await page.getByRole('button', { name: t('expenses.form.save') }).click()
  await expect(page.getByRole('link', { name: new RegExp(description) })).toContainText('$12.50')

  await page.goForward()
  await expect(page).toHaveURL(new RegExp(`/groups/${group.id}$`))
  await expect(page.getByRole('link', { name: new RegExp(description) })).toBeVisible()
})
