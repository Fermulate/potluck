import { t } from '@potluck/i18n'
import {
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { beforeEach, describe, expect, it } from 'vitest'
import { closeSheetsOnBack, useGoBack } from '@/lib/back'
import { useDiscardGuard } from './use-discard-guard'

window.scrollTo = () => {}
const TITLE = 'Discard this?'

function Form() {
  const [text, setText] = useState('')
  const goBack = useGoBack()
  const guard = useDiscardGuard({ dirty: text !== '', title: TITLE, onClose: goBack })
  return (
    <>
      <input aria-label="Name" value={text} onChange={(e) => setText(e.target.value)} />
      <button type="button" onClick={guard.close}>
        Close
      </button>
      <Link to={'/list' as never}>Elsewhere</Link>
      {guard.dialog}
    </>
  )
}

const pause = (ms = 90) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)))

/** The list, then the form on top of it, in the browser's own history. */
async function openForm() {
  window.history.pushState(null, '', '/list')
  const root = createRootRoute({ component: () => <Outlet /> })
  const at = (path: string, component: () => React.ReactNode) =>
    createRoute({ getParentRoute: () => root, path, component })
  const history = createBrowserHistory()
  const router = createRouter({
    routeTree: root.addChildren([at('/list', () => <p>The list</p>), at('/form', Form)]),
    history,
  })
  closeSheetsOnBack(history)
  render(<RouterProvider router={router as never} />)
  await screen.findByText('The list')
  await act(() => router.navigate({ to: '/form' as never }))
  await screen.findByLabelText('Name')
  return history
}

const type = (value: string) =>
  fireEvent.change(screen.getByLabelText('Name'), { target: { value } })
const dialog = () => screen.findByRole('dialog', { name: TITLE })
const answer = (name: string) => fireEvent.click(screen.getByRole('button', { name }))

describe('useDiscardGuard', () => {
  let history: Awaited<ReturnType<typeof openForm>>
  beforeEach(async () => {
    history = await openForm()
    return () => history.destroy()
  })

  it('closes without a word when nothing was typed', async () => {
    answer('Close')
    await screen.findByText('The list')
    expect(window.location.pathname).toBe('/list')
  })

  it('asks before closing, and keeps the entry when told to', async () => {
    type('Tacos')
    await pause()
    answer('Close')
    await dialog()
    answer(t('common.keepEditing'))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(screen.getByLabelText('Name')).toHaveValue('Tacos')
    await pause()
    answer('Close')
    await dialog()
    answer(t('common.discard'))
    await screen.findByText('The list')
  })

  it('asks on the way back too, and once', async () => {
    type('Tacos')
    await pause()
    act(() => window.history.back())
    await dialog()
    expect(window.location.pathname).toBe('/form')
    await pause()
    answer(t('common.discard'))
    await screen.findByText('The list')
    expect(window.location.pathname).toBe('/list')
  })

  it('asks when a link elsewhere on the page is followed', async () => {
    type('Tacos')
    await pause()
    fireEvent.click(screen.getByRole('link', { name: 'Elsewhere' }))
    await dialog()
    expect(screen.getByLabelText('Name')).toHaveValue('Tacos')
    answer(t('common.discard'))
    await screen.findByText('The list')
  })
})
