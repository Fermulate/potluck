import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { leaveBackEntries, pageChanged } from './back-to-close'
import { Sheet, SheetContent } from './sheet'

const settled = () => new Promise((resolve) => setTimeout(resolve, 30))
const depth = () => (window.history.state as { potluckLayer?: number } | null)?.potluckLayer ?? 0

/** What the router sees: a page change when the entry's key changes. */
const routerSaw = vi.fn()
let pages = 0

async function goTo(path: string, replace = false) {
  await leaveBackEntries()
  const key = `page-${++pages}`
  window.history[replace ? 'replaceState' : 'pushState']({ __TSR_key: key }, '', path)
  pageChanged(key)
}

async function goForward() {
  window.history.forward()
  await settled()
  await settled()
}

async function goBack() {
  window.history.back()
  await settled()
  await settled()
}

function Nested({ dismissible = true }: { dismissible?: boolean }) {
  const [first, setFirst] = useState(false)
  const [second, setSecond] = useState(false)
  return (
    <>
      <button type="button" onClick={() => setFirst(true)}>
        Open first
      </button>
      <Sheet open={first} onOpenChange={setFirst}>
        <SheetContent title="First" closeLabel="Close first" dismissible={dismissible}>
          <button type="button" onClick={() => setSecond(true)}>
            Open second
          </button>
          <Sheet open={second} onOpenChange={setSecond}>
            <SheetContent title="Second" closeLabel="Close second">
              Inside
            </SheetContent>
          </Sheet>
        </SheetContent>
      </Sheet>
    </>
  )
}

const openSheet = async (name: 'first' | 'second') => {
  await userEvent.click(screen.getByRole('button', { name: `Open ${name}` }))
  await settled()
}
const gone = (name: string) =>
  waitFor(() => expect(screen.queryByRole('dialog', { name })).not.toBeInTheDocument())

beforeEach(async () => {
  await goTo('/before')
  await goTo('/page')
  routerSaw.mockClear()
  window.addEventListener('popstate', routerSaw)
  return () => window.removeEventListener('popstate', routerSaw)
})

describe('going back with something open', () => {
  it('closes the sheet and stays on the page, and the next one leaves', async () => {
    render(<Nested />)
    await openSheet('first')
    await goBack()
    await gone('First')
    expect(window.location.pathname).toBe('/page')
    expect(routerSaw).not.toHaveBeenCalled()
    await goBack()
    expect(window.location.pathname).toBe('/before')
    expect(routerSaw).toHaveBeenCalledOnce()
  })

  it('closes nested sheets one at a time', async () => {
    render(<Nested />)
    await openSheet('first')
    await openSheet('second')
    await goBack()
    await gone('Second')
    expect(screen.getByRole('dialog', { name: 'First' })).toBeInTheDocument()
    await goBack()
    await gone('First')
    expect(window.location.pathname).toBe('/page')
  })

  it('leaves no entry behind when the sheet is closed by hand', async () => {
    render(<Nested />)
    await openSheet('first')
    expect(depth()).toBe(1)
    await userEvent.click(screen.getByRole('button', { name: 'Close first' }))
    await settled()
    expect(depth()).toBe(0)
    await goBack()
    expect(window.location.pathname).toBe('/before')
  })

  it('does not put a page reached from a sheet on top of its entry', async () => {
    const { unmount } = render(<Nested />)
    await openSheet('first')
    // A link inside the sheet: the page changes and the sheet goes with it.
    await goTo('/linked')
    unmount()
    await settled()
    expect(routerSaw).not.toHaveBeenCalled()
    await goBack()
    expect(window.location.pathname).toBe('/page')
    expect(depth()).toBe(0)
    // And the router hears of it, or the linked page would stay on screen.
    expect(routerSaw).toHaveBeenCalledOnce()
  })

  it('leaves going back to the router on a page where nothing is open', async () => {
    render(<Nested />)
    await openSheet('first')
    await userEvent.click(screen.getByRole('button', { name: 'Close first' }))
    await settled()
    await goTo('/linked')
    await goBack()
    expect(window.location.pathname).toBe('/page')
    expect(routerSaw).toHaveBeenCalledOnce()
  })

  it('steps off a dead entry reached with forward, so the next back is one page', async () => {
    render(<Nested />)
    await openSheet('first')
    await goBack()
    await gone('First')
    await goForward()
    expect(depth()).toBe(0)
    expect(routerSaw).not.toHaveBeenCalled()
    await goBack()
    expect(window.location.pathname).toBe('/before')
  })

  it('does not bring back a form that saved and was replaced', async () => {
    const { unmount } = render(<Nested />)
    await openSheet('first')
    // Saving leaves the form for another page, in its place.
    await goTo('/saved', true)
    unmount()
    await settled()
    await goForward()
    expect(window.location.pathname).toBe('/saved')
    expect(routerSaw).not.toHaveBeenCalled()
  })

  it('tells the router when a dead entry is reached from another page', async () => {
    const { unmount } = render(<Nested />)
    await openSheet('first')
    await goTo('/saved', true)
    unmount()
    await settled()
    await goBack()
    expect(window.location.pathname).toBe('/before')
    routerSaw.mockClear()
    window.history.go(2)
    await settled()
    await settled()
    expect(window.location.pathname).toBe('/saved')
    expect(routerSaw).toHaveBeenCalledOnce()
  })

  it('keeps a sheet that must be answered, and the page under it', async () => {
    render(<Nested dismissible={false} />)
    await openSheet('first')
    await goBack()
    await settled()
    expect(screen.getByRole('dialog', { name: 'First' })).toBeInTheDocument()
    expect(window.location.pathname).toBe('/page')
    await goBack()
    expect(window.location.pathname).toBe('/page')
  })

  describe('on a page too busy to step back at once', () => {
    /**
     * The next step back is asked for just as the page gets busy for half a second, and lands a
     * moment after. Resolves once the page is free again, before the step has landed.
     */
    function busyOnStepBack() {
      const go = window.history.go.bind(window.history)
      return new Promise<void>((resolve) => {
        const spy = vi.spyOn(window.history, 'go').mockImplementationOnce((delta) => {
          const until = performance.now() + 500
          while (performance.now() < until);
          setTimeout(() => go(delta), 10)
          resolve()
        })
        onTestFinished(() => spy.mockRestore())
      })
    }

    it('keeps a sheet opened right after another was closed', async () => {
      const sheets = (shown: 'First' | 'Second' | null) => (
        <>
          <Sheet open={shown === 'First'} onOpenChange={onFirst}>
            <SheetContent title="First" closeLabel="Close first" />
          </Sheet>
          <Sheet open={shown === 'Second'} onOpenChange={onSecond}>
            <SheetContent title="Second" closeLabel="Close second" />
          </Sheet>
        </>
      )
      const onFirst = vi.fn()
      const onSecond = vi.fn()
      const { rerender } = render(sheets('First'))
      await settled()
      const busy = busyOnStepBack()
      rerender(sheets(null))
      await busy
      rerender(sheets('Second'))
      await settled()
      await settled()
      expect(onSecond).not.toHaveBeenCalled()
      // Going back still closes it, and not the page under it.
      await goBack()
      expect(onSecond).toHaveBeenCalledWith(false)
      expect(window.location.pathname).toBe('/page')
    })

    it('stays on the page a link in a sheet led to', async () => {
      const { unmount } = render(<Nested />)
      await openSheet('first')
      void busyOnStepBack()
      await goTo('/linked')
      unmount()
      await settled()
      await settled()
      expect(window.location.pathname).toBe('/linked')
      expect(routerSaw).not.toHaveBeenCalled()
    })
  })
})
