import { bannerLine, packLine, savedWhen, unsyncedAsk, type BannerFacts } from './wording'

const at = (text: string) => new Date(text).getTime()
const now = at('2026-11-21T14:30:00')

const facts = (over: Partial<BannerFacts>): BannerFacts => ({
  connection: 'online', answers: 0, stalled: false, staleSince: null, now, ...over,
})

test('a copy saved earlier today is given its time, and an older one its day', () => {
  expect(savedWhen(at('2026-11-21T14:05:00'), now)).toBe('today at 2:05 PM')
  expect(savedWhen(at('2026-11-21T00:07:00'), now)).toBe('today at 12:07 AM')
  expect(savedWhen(at('2026-11-21T12:00:00'), now)).toBe('today at 12:00 PM')
  expect(savedWhen(at('2026-11-17T09:00:00'), now)).toBe('on Tue, Nov 17')
})

test('online with nothing stuck, the banner has nothing to say', () => {
  expect(bannerLine(facts({}))).toBeNull()
  // writes on their way out are not worth a line
  expect(bannerLine(facts({ answers: 2 }))).toBeNull()
})

test('offline says so, and says when what is on screen was saved', () => {
  expect(bannerLine(facts({ connection: 'offline' }))).toBe("You're offline.")
  expect(bannerLine(facts({ connection: 'offline', staleSince: at('2026-11-21T14:05:00') })))
    .toBe("You're offline. Showing what was saved today at 2:05 PM.")
})

test('a waking server gets the sentence that says how long it can take', () => {
  expect(bannerLine(facts({ connection: 'waking' }))).toBe('Waking the server. This can take a minute.')
  expect(bannerLine(facts({ connection: 'waking', staleSince: at('2026-11-20T08:00:00') })))
    .toBe('Waking the server. This can take a minute. Showing what was saved on Fri, Nov 20.')
})

test('answers that have not reached the server are counted', () => {
  expect(bannerLine(facts({ connection: 'offline', answers: 1 }))).toBe("You're offline. 1 answer waiting to sync.")
  expect(bannerLine(facts({ connection: 'waking', answers: 3, staleSince: at('2026-11-21T14:05:00') })))
    .toBe('Waking the server. This can take a minute. Showing what was saved today at 2:05 PM. 3 answers waiting to sync.')
  expect(bannerLine(facts({ answers: 3, stalled: true }))).toBe('3 answers waiting to sync.')
})

test('online with a saved copy on screen, the server answered with an error, and the line says that', () => {
  expect(bannerLine(facts({ staleSince: at('2026-11-21T14:05:00') })))
    .toBe('Study OS hit a problem on the server. Showing what was saved today at 2:05 PM.')
})

test('a saved course says so with the time it was saved, or the day when that was not today', () => {
  expect(packLine(at('2026-11-21T14:05:00'), now)).toBe('Saved for offline use today at 2:05 PM.')
  expect(packLine(at('2026-11-17T09:00:00'), now)).toBe('Saved for offline use on Tue, Nov 17.')
})

test('signing out asks only when something has not synced, and counts the answers', () => {
  expect(unsyncedAsk(0, 0)).toBeNull()
  expect(unsyncedAsk(1, 1)).toBe('1 answer has not synced yet. Signing out now deletes it from this device.')
  expect(unsyncedAsk(2, 23)).toBe('23 answers have not synced yet. Signing out now deletes them from this device.')
  // a quiz that was cleared offline is a waiting write that carries no answer
  expect(unsyncedAsk(1, 0)).toBe('A saved change has not synced yet. Signing out now deletes it from this device.')
})
