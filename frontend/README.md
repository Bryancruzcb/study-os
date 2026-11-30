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
  keeps its answer and returns it when the server cannot be reached.
- **The pack** (`pack.ts`). Opening a course online saves what it needs offline: today's
  study queue, the quiz list and its run, every question's review, the lectures, the exams with
  their readiness and earlier mocks, and the dashboard. It is fetched again when it is over an
  hour old, was made on an earlier day, or the bank's counts changed. One line under the course
  says when it was saved.
- **The outbox** (`outbox.ts`). Study answers, quiz progress and mock exam results wait
  there and are sent in order when the connection returns. Each is safe to send twice: a study
  answer carries a `clientId`, the other two are PUTs.
- **Study** takes its next question from the saved queue and marks it from the saved
  reviews. The student marks a written answer against the model answer. Changing a verdict
  waits until the answer has synced.

Uploads, generating questions, editing courses and exams, changing a verdict and reporting a
question still need the server, and say so.

`src/offline/flows.test.ts` runs these flows end to end on a fake store and a fake `fetch`.
