# Study OS frontend

The React and TypeScript client. A home of course tiles, then three tabs inside a course:
Practice (with a Study / Quiz / Mock exam switch), Bank and Dashboard. Vite serves it and proxies `/api`
to the backend on port 8080, so I have to have the backend and Postgres running before
anything loads.

    npm install
    npm run dev     # dev server on http://localhost:5173
    npm test        # Vitest, no backend and no API key needed
    npm run build   # type check, then the production bundle

The README at the repository root covers what Study OS does and how to start the
backend and the database.

## Working with no connection

The production build registers a service worker, so the app opens from its cache. The data
comes from what `src/offline/` has saved in IndexedDB, under the signed-in username.

- **Saved reads** (`reads.ts`, `saved.ts`). A GET that goes through `cached()` in `api.ts`
  keeps its answer and returns it when the server cannot be reached. Quiz progress is read
  with `fromServer`: it waits for the server in full, because another device may have moved
  the run on, and uses the saved run only when the request fails or the server is already
  known not to be answering.
- **The pack** (`pack.ts`). Opening a course online saves what it needs offline: today's
  study queue, the quiz list and its run, every question's review, the lectures, the exams with
  their readiness and earlier mocks, and the dashboard. It is fetched again when it is over an
  hour old, was made on an earlier day, or the bank's counts changed. One line under the course
  says when it was saved.
- **The outbox** (`outbox.ts`). Study answers, quiz progress and mock exam results wait
  there and are sent in order when the connection returns. Each is safe to send twice: a study
  answer carries a `clientId`, the other two are PUTs. A 2xx counts as sent only when it is
  JSON, or an empty 204 to a DELETE. A write the server answers with an error of its own (a
  5xx other than 502, 503 or 504) three times, while `GET /api/auth/me` still answers, is set
  aside so the writes behind it can go. It stays on the device, and the banner offers "Try
  again". Whichever tab sends a write tells the others over a BroadcastChannel, so the page
  that queued it hears how it ended.
- **Study** takes its next question from the saved queue and marks it from the saved
  reviews. The student marks a written answer against the model answer. Changing a verdict
  waits until the answer has synced. The answer boxes in study, the quiz and the mock exam
  stop at 8000 characters (`ANSWER_MAX_CHARS` in `study.ts`), the server's limit, and a
  longer text is cut to that before it is sent or queued.

Uploads, generating questions, editing courses and exams, changing a verdict and reporting a
question still need the server, and say so.

**Signing out** takes effect in the browser at once. A sign-out the server could not be told
of (no connection, or the server asleep) is remembered in `localStorage` as owed and sent when
the server can be reached (`auth.ts`, `offline/signout.ts`). While it is owed nobody is signed
in on this browser, whatever the server's session says. An account other than the one this
browser last showed its pages to lands on the home page when it signs in (`landsHome` in
`auth.ts`).

**A new build** never reloads a page that is open. The first page load after the new build
has installed is answered with it, and the page a student has open keeps the build it loaded.
If that page then needs a file the server no longer has (the diagram library, the photo
converter), the banner says a new version is ready and offers "Reload". A reload made
straight after a deploy can still open the old build, because that load is when the browser
first hears of the new worker; the load after it opens the new one. `src/sw/routes.ts`
writes the flow down, and its decisions are tested in `src/sw/routes.test.ts`.

`src/offline/flows.test.ts` runs these flows end to end on a fake store and a fake `fetch`.
