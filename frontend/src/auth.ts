/* Who is signed in, for the gate and the nav: a username, or null. Every call that answers 401 marks
   the page signed out, so a session that ends brings the sign-in form back wherever the page was.

   The username is remembered in this browser, so the next visit opens on that account's saved
   data at once, before the server has said anything and even when it cannot be reached. Only the
   server's 401 or the Sign out button forgets it.

   Signing out has to stick when the server cannot be told: its session and cookie live on, and
   would sign the account back in on the next load. So a sign-out is remembered as owed from the
   moment it is asked for until the server has ended the session (offline/signout.ts sends it),
   and while it is owed nobody is signed in here, whatever the server says about that session. */

const INVITE_KEY = 'studyos.invite'
export const USER_KEY = 'studyos.user'
/* present while the server is owed a sign-out it has not been told of */
export const SIGN_OUT_KEY = 'studyos.signout'
/* the account this browser last showed its pages to, kept through a sign-out */
export const LAST_USER_KEY = 'studyos.lastUser'
const LINK = /^#invite=(.+)$/

function stored(key: string): string | null {
  try {
    return localStorage.getItem(key) || null
  } catch {
    // storage can throw in a private window or with site data blocked; the server will say who
    return null
  }
}

/* false when storage would not take it, and the value is then remembered for this visit only */
function store(key: string, value: string | null): boolean {
  try {
    if (value) localStorage.setItem(key, value)
    else localStorage.removeItem(key)
    return true
  } catch {
    return false
  }
}

const remembered = () => stored(USER_KEY)

// only for a browser whose storage throws: the debt then lasts this visit
let owedHere = false

/* Read from storage every time, not kept: another tab may owe the sign-out, or have paid it by
   signing an account in, and a sign-out sent after that would end the new session. */
export function signOutOwed(): boolean {
  return owedHere || stored(SIGN_OUT_KEY) !== null
}

/* the server has ended the session, or a new sign-in has replaced it */
export function signOutPaid(): void {
  owedHere = false
  store(SIGN_OUT_KEY, null)
}

let user: string | null = signOutOwed() ? null : remembered()
let lastShown: string | null = stored(LAST_USER_KEY)
// storage can throw (a private window, blocked site data); the invite then lasts this visit
let inviteFallback: string | null = null
const listeners = new Set<() => void>()

export function getUser(): string | null {
  return user
}

export function setUser(next: string | null) {
  if (user === next) return
  user = next
  store(USER_KEY, next)
  listeners.forEach(listener => listener())
}

export function markSignedOut() {
  setUser(null)
}

/* Sign out was pressed. The account leaves this browser now, and the server is owed the
   sign-out until it has taken it. Owed first, so nothing between the two lines can find the
   account gone and the debt not yet written. */
export function signOut(): void {
  owedHere = !store(SIGN_OUT_KEY, '1')
  setUser(null)
}

/* The account this browser last showed its pages to; null on a browser that has shown none. */
export function getLastAccount(): string | null {
  return lastShown
}

/* the gate calls this once an account's pages are on screen */
export function markAccountShown(name: string | null): void {
  if (lastShown === name) return
  lastShown = name
  store(LAST_USER_KEY, name)
}

/* Whether an account that has just been signed in starts on Home. It does when this browser
   last held a different one: the address then points into that account's course, which this
   one does not have. The same account signing in again stays where it was. */
export function landsHome(last: string | null, account: string): boolean {
  return last !== null && last !== account
}

/* Another tab of this browser signed in or out. The session cookie is shared, so this tab's
   requests are already that account's: it follows at once, and never saves the new account's
   answers under the old name. Returns the teardown. */
export function followOtherTabs(): () => void {
  const onStorage = (event: StorageEvent) => {
    // a null key is storage cleared whole
    if (event.key !== null && event.key !== USER_KEY && event.key !== SIGN_OUT_KEY) return
    const next = signOutOwed() ? null : remembered()
    if (next === user) return
    // the other tab has already written it, so only this tab's own copy changes
    user = next
    listeners.forEach(listener => listener())
  }
  window.addEventListener('storage', onStorage)
  return () => window.removeEventListener('storage', onStorage)
}

export function onAuthChange(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/* An invite arrives inside the shared link as #invite=<code>. This runs once before the app renders.
   The code is kept for the sign-up form and taken out of the address bar, so it is not copied along
   with a link to some page. */
export function takeInviteFromLink() {
  const match = LINK.exec(window.location.hash)
  if (!match) return
  let code = match[1]
  try {
    code = decodeURIComponent(code)
  } catch {
    // a stray % is part of the code, not an escape
  }
  inviteFallback = code
  try {
    localStorage.setItem(INVITE_KEY, code)
  } catch {
    // kept in memory only
  }
  window.history.replaceState(null, '', window.location.pathname + window.location.search)
}

export function getInvite(): string | null {
  try {
    return localStorage.getItem(INVITE_KEY) ?? inviteFallback
  } catch {
    return inviteFallback
  }
}

/* an invite is used up once its account exists, so the next person on this browser is not handed it */
export function clearInvite() {
  inviteFallback = null
  try {
    localStorage.removeItem(INVITE_KEY)
  } catch {
    // nothing was stored
  }
}
