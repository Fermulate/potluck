import { useEffect, useEffectEvent } from 'react'

/**
 * Makes the browser's back button (and Android's back gesture) close what is open on top of the
 * page instead of leaving the page. `SheetContent` uses it, so every sheet and dialog gets it.
 *
 * Each open layer has one extra history entry with the page's own address. Going back lands on
 * the entry below, which closes the top layer. A layer that closes any other way steps back off
 * its entry, so the history is left as it was found. What remains is a dead entry ahead, which the
 * browser's forward button can still reach: landing on one steps straight back off it.
 *
 * The router never hears about these entries: they are written with the native `pushState` (the
 * router wraps the one on `window.history`) and their `popstate` stops here. Before the router
 * writes an entry of its own it has to wait for `leaveBackEntries()`, or the new page would sit on
 * top of them (`closeSheetsOnBack` in the web app).
 */

/** How many layers deep a history entry is. Kept in the entry, so it survives a reload. */
const DEPTH = 'potluckLayer'
/**
 * A traversal normally lands within a few ms. Never wait for one that does not. Counted in ticks,
 * as a page busy for longer than all of them gets one: a step given up on too early would land
 * later and pass for the person going back.
 */
const LANDING_TICKS = 8
const TICK_MS = 50

interface Layer {
  close: () => void
}

interface Entry {
  /** The router's key for the page entry, shared by the layers on top of it. */
  page: string
  depth: number
}

/** Open layers, the top one last. */
const open: Layer[] = []
/** The entry last known to be current: the page on screen and its open layers. */
let at: Entry = { page: '', depth: 0 }
let listening = false
let timer: ReturnType<typeof setTimeout> | undefined
/** A step back of our own on its way, and the page it was taken from. */
let traversal: { done: Promise<void>; land: () => void; from: string } | null = null

function currentEntry(): Entry {
  const state = window.history.state as Record<string, unknown> | null
  const page = state?.['__TSR_key'] ?? window.location.href
  return { page: String(page), depth: Number(state?.[DEPTH] ?? 0) }
}

function onPopState(event: PopStateEvent) {
  const from = at
  at = currentEntry()
  if (traversal) {
    // Back on the page on screen there is nothing to tell. Anywhere else the router has to follow.
    if (at.page === traversal.from) event.stopImmediatePropagation()
    traversal.land()
    return
  }
  // Another page is the router's business, except a dead entry, left ahead by a sheet or a form
  // that is gone: off it again before anyone sees it.
  if (at.page !== from.page) {
    if (at.depth === 0) return
    event.stopImmediatePropagation()
    void stepBack(at.depth, from.page)
    return
  }
  event.stopImmediatePropagation()
  if (at.depth >= from.depth) {
    schedule()
    return
  }
  if (open.length > at.depth) {
    for (const layer of open.slice(at.depth).reverse()) layer.close()
    // A layer may stay (a dialog that is saving, a form that asks first): it gets its entry back.
    schedule(50)
  } else {
    // An entry with nothing open on it any more, like after a reload: this step back was for the page.
    window.history.back()
  }
}

function listen() {
  at = currentEntry()
  if (listening) return
  listening = true
  // Capture runs before the router's own listener.
  window.addEventListener('popstate', onPopState, true)
}

/** Steps back over `count` entries, from the page `from` is the key of, and resolves once there. */
function stepBack(count: number, from = at.page): Promise<void> {
  let land = () => {}
  const done = new Promise<void>((resolve) => {
    let ticks = 0
    const waiting = setInterval(() => {
      if (++ticks === LANDING_TICKS) land()
    }, TICK_MS)
    land = () => {
      clearInterval(waiting)
      traversal = null
      at = currentEntry()
      resolve()
    }
  })
  traversal = { done, land, from }
  window.history.go(-count)
  return done
}

/** Brings the number of entries in line with the number of open layers. */
async function settle() {
  if (traversal) await traversal.done
  at = currentEntry()
  if (at.depth > open.length) {
    await stepBack(at.depth - open.length)
    return
  }
  while (at.depth < open.length) {
    const state = { ...(window.history.state as object | null), [DEPTH]: at.depth + 1 }
    History.prototype.pushState.call(window.history, state, '')
    at = currentEntry()
  }
}

function schedule(delay = 0) {
  clearTimeout(timer)
  timer = setTimeout(() => void settle(), delay)
}

/**
 * Starts listening. Call once as the app starts: a page reloaded with a sheet open is still on
 * the sheet's entry, and this steps off it.
 */
export function watchBackEntries() {
  listen()
  schedule()
}

/** Tells this module the router has just written a page entry, by its key. */
export function pageChanged(key: string) {
  at = { page: key, depth: 0 }
}

/**
 * Steps off the entries of open layers, for code about to navigate. Layers still open afterwards
 * get theirs back on the new entry.
 */
export async function leaveBackEntries(): Promise<void> {
  if (typeof window === 'undefined' || !listening) return
  clearTimeout(timer)
  if (traversal) await traversal.done
  at = currentEntry()
  if (at.depth > 0) await stepBack(at.depth)
  if (open.length > 0) schedule(50)
}

/** While `active`, going back calls `onBack` instead of leaving the page. */
export function useBackToClose(active: boolean, onBack: () => void) {
  const close = useEffectEvent(onBack)
  useEffect(() => {
    if (!active) return
    const layer: Layer = { close: () => close() }
    listen()
    open.push(layer)
    schedule()
    return () => {
      open.splice(open.indexOf(layer), 1)
      schedule()
    }
  }, [active])
}
