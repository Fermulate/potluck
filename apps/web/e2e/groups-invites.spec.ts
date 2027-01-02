import { t } from '@potluck/i18n'
import { createInvite } from '@potluck/api'
import type { Locator } from '@playwright/test'
import { groupWith } from './support/api'
import { expect, test, unique } from './support/fixtures'

test('create a group, share an invite, and a signed out friend joins', async ({
  newUser,
  openAs,
}) => {
  const [owner, friend] = await Promise.all([newUser(), newUser()])
  const page = await openAs(owner)

  await page.goto('/groups')
  await expect(page.getByRole('heading', { level: 1, name: t('groups.title') })).toBeVisible()
  await page
    .getByRole('button', { name: t('groups.new') })
    .filter({ visible: true })
    .first()
    .click()

  const groupName = unique('Cabin trip')
  const sheet = page.getByRole('dialog', { name: t('groups.create.title') })
  await sheet.getByLabel(t('groups.create.nameLabel')).fill(groupName)
  await sheet.getByLabel(t('groups.create.currencyLabel')).selectOption('USD')
  await sheet.getByRole('button', { name: t('groups.create.submit') }).click()

  // A new group opens on its members tab with the invite panel right there. One tap makes a
  // link with the default settings, and the newest link sits on top ready to copy.
  await expect(page).toHaveURL(/\/groups\/[^/]+\/members$/)
  await expect(page.getByRole('heading', { name: groupName })).toBeVisible()
  const invites = page.getByRole('region', { name: t('members.alone.title') })
  await expect(invites.getByRole('button', { name: t('invites.settings') })).toBeVisible()
  await invites.getByRole('button', { name: t('invites.create') }).click()
  const latest = invites.getByRole('region', { name: t('invites.latest') })
  const link = latest.getByText(/\/join\//)
  await expect(link).toBeVisible()
  await expect(latest.getByRole('button', { name: t('invites.copyLink') })).toBeVisible()
  const code = /\/join\/(\S+)/.exec((await link.textContent()) ?? '')?.[1]
  expect(code).toBeTruthy()

  // The friend opens the link signed out, signs in and accepts.
  const guest = await openAs(null)
  await guest.goto(`/join/${code}`)
  await expect(guest.getByText(groupName).first()).toBeVisible()
  await guest.getByRole('link', { name: t('invites.join.signInToJoin') }).click()

  await expect(guest).toHaveURL(/\/sign-in/)
  await guest.getByLabel(t('auth.fields.email')).fill(friend.email)
  await guest.getByLabel(t('auth.fields.password'), { exact: true }).fill(friend.password)
  await guest.getByRole('button', { name: t('auth.signIn.submit') }).click()

  await expect(guest).toHaveURL(new RegExp(`/join/${code}`))
  await guest.getByRole('button', { name: t('invites.join.accept', { group: groupName }) }).click()
  await expect(guest).toHaveURL(/\/groups\/[^/]+$/, { timeout: 15_000 })

  // The owner sees the new member.
  await page.reload()
  await expect(page.getByText(friend.name).first()).toBeVisible()

  // Revoking from the invite sheet by mistake: one tap on Undo, right there, brings it back.
  await page.getByRole('button', { name: t('members.invite') }).click()
  const inviteSheet = page.getByRole('dialog', { name: t('invites.title') })
  const sheetLink = inviteSheet.getByRole('region', { name: t('invites.latest') })
  await expect(sheetLink.getByText(`/join/${code}`)).toBeVisible()
  await sheetLink.getByRole('button', { name: t('invites.revoke') }).click()
  await expect(inviteSheet.getByText(t('invites.revoked'))).toBeVisible()
  await expect(sheetLink).toBeHidden()
  await inviteSheet.getByRole('button', { name: t('common.undo') }).click()
  await expect(inviteSheet).toBeVisible()
  await expect(sheetLink.getByText(`/join/${code}`)).toBeVisible()
  await expect(inviteSheet.getByText(t('invites.revoked'))).toBeHidden()

  // And the link still lets people in.
  const later = await openAs(null)
  await later.goto(`/join/${code}`)
  await expect(later.getByRole('link', { name: t('invites.join.signInToJoin') })).toBeVisible()
})

test('someone who signs up from an invite is in the group without another tap', async ({
  newUser,
  openAs,
}) => {
  const owner = await newUser()
  const group = await groupWith(owner, [])
  const { code } = await createInvite(owner.client, { groupId: group.id })

  const page = await openAs(null)
  await page.goto(`/join/${code}`)
  await page.getByRole('link', { name: t('invites.join.signUpToJoin') }).click()
  const name = unique('Nia')
  await page.getByLabel(t('auth.fields.name')).fill(name)
  await page.getByLabel(t('auth.fields.email')).fill(`${name.toLowerCase()}@potluck.test`)
  await page.getByLabel(t('auth.fields.password'), { exact: true }).fill('potluck-e2e-pass')
  await page.getByRole('button', { name: t('auth.signUp.submit') }).click()
  await page.getByRole('button', { name: t('onboarding.profile.save') }).click()

  await expect(page).toHaveURL(new RegExp(`/groups/${group.id}$`))
  await expect(page.getByText(t('invites.join.welcome', { group: group.name }))).toBeVisible()
})

test('a sign-up link made up to look like an invite joins nothing by itself', async ({
  newUser,
  openAs,
}) => {
  const owner = await newUser()
  const group = await groupWith(owner, [])
  const { code } = await createInvite(owner.client, { groupId: group.id })

  const page = await openAs(null)
  await page.goto(`/sign-up?redirect=${encodeURIComponent(`/join/${code}`)}`)
  const name = unique('Nia')
  await page.getByLabel(t('auth.fields.name')).fill(name)
  await page.getByLabel(t('auth.fields.email')).fill(`${name.toLowerCase()}@potluck.test`)
  await page.getByLabel(t('auth.fields.password'), { exact: true }).fill('potluck-e2e-pass')
  await page.getByRole('button', { name: t('auth.signUp.submit') }).click()
  await page.getByRole('button', { name: t('onboarding.profile.save') }).click()

  // The invite itself, and the choice.
  await expect(page).toHaveURL(new RegExp(`/join/${code}$`))
  await expect(
    page.getByRole('button', { name: t('invites.join.accept', { group: group.name }) }),
  ).toBeVisible()
})

test('a one-word group name stays on a phone screen on its invite page', async ({
  newUser,
  openAs,
}) => {
  const [owner, friend] = await Promise.all([newUser(), newUser()])
  // No hyphen: a browser may break a line there.
  const name = `${unique('Supercalifragilistic')}Weekendawaywitheveryonewelike`.replace('-', '')
  const group = await groupWith(owner, [], { name })
  const { code } = await createInvite(owner.client, { groupId: group.id })
  const fits = (shown: Locator) => shown.evaluate((el) => el.scrollWidth <= el.clientWidth)

  const page = await openAs(friend)
  await page.goto(`/join/${code}`)
  const heading = page.getByRole('heading', { level: 1, name })
  const join = page.getByRole('button', { name: t('invites.join.accept', { group: name }) })
  await expect(join).toBeVisible()
  for (const shown of [heading, join]) {
    expect.soft(await fits(shown)).toBe(true)
    const box = (await shown.boundingBox())!
    expect.soft(box.x).toBeGreaterThanOrEqual(0)
    expect.soft(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width)
  }

  // Once in, the same link says so, with the name in the sentence.
  const member = await openAs(owner)
  await member.goto(`/join/${code}`)
  const already = member.getByText(t('invites.join.alreadyMember', { group: name }))
  await expect(already).toBeVisible()
  const width = (await already.boundingBox())!.width
  expect(await fits(already)).toBe(true)
  expect(width).toBeLessThanOrEqual(member.viewportSize()!.width)
})
