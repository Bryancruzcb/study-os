/* Every wait the offline layer makes, named in one place. The free host stops the service after
   15 idle minutes and takes 82 to 112 seconds to start it again; while it starts, a request is
   held open with no answer, so each of these decides how long the page waits before it says so. */

/* a read: long enough for a big bank on a slow phone, short enough that a held request reads as waking */
export const READ_TIMEOUT_MS = 12_000
/* an ordinary write: a JSON body the server answers from its database */
export const WRITE_TIMEOUT_MS = 20_000
/* a study answer: a short answer is graded by a model call before the server replies */
export const GRADE_TIMEOUT_MS = 120_000
/* "who is signed in" is the first call of a visit and a tiny one, so it finds a sleeping server first */
export const AUTH_CHECK_TIMEOUT_MS = 6_000
/* the gate asks again this long after a check that got no answer */
export const AUTH_RETRY_MS = 5_000
/* a sign-out the server answered with an error is sent again this long after */
export const SIGN_OUT_RETRY_MS = 5_000
export const PING_TIMEOUT_MS = 6_000
/* while not online, /api/ping is asked again this long after the last try ended */
export const PING_RETRY_MS = 5_000
/* with a saved copy in hand, how long a read still waits for the network before it shows the copy */
export const STALE_GRACE_MS = 500
/* a read with nothing saved waits this long for a waking server before it gives up */
export const WAKE_PATIENCE_MS = 180_000
/* writes the server could not take yet are tried again this often while the app is online */
export const OUTBOX_RETRY_MS = 30_000
/* a saved copy shown because the server answered with an error is asked for again this often */
export const STALE_RETRY_MS = 30_000
/* the banner waits this long before it reports a lost connection, so a blip never flashes it */
export const BANNER_SETTLE_MS = 500
/* the banner reads the clock this often, so "saved today" stays true past midnight */
export const BANNER_CLOCK_MS = 60_000
/* a course's saved pack is fetched again once it is this old */
export const PACK_MAX_AGE_MS = 60 * 60_000
/* a pack starts this long after a course is opened, so the page's own requests go first and a
   course passed through on the way to another is not fetched at all */
export const PACK_SETTLE_MS = 2_000
/* one read of a pack: every question's review in one answer can be large on a slow phone */
export const PACK_READ_TIMEOUT_MS = 60_000
/* a tab left open asks for a newer build at most this often, when it comes back into view */
export const UPDATE_CHECK_MS = 60 * 60_000
