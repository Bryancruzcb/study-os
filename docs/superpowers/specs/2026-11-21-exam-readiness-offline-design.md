# Exam readiness, mock exams, offline mode and a faster first load

Date: 2026-11-21. Branch: `feat/exam-readiness-offline`.

Four additions, designed together because they share pieces: the mock exam feeds the
readiness score, the offline layer carries the mock result and the study answers, and the
same service worker that makes the app work offline also hides the host's slow wake.

## 1. Exam readiness

### What the student sees

For each exam that is today or later: "68% ready", how many topics are secure, shaky,
weak and not started, and the weakest topics by name with their lecture and slides.

### The rule

A topic is a concept with at least one ACTIVE question. An exam covers the topics of the
lectures it lists.

For each topic, collect its **outcomes** in time order:

- every graded study attempt (verdict CORRECT or INCORRECT, never PENDING), at the
  attempt's `createdAt`;
- every answer in a saved mock exam, at the mock's `finishedAt`, then by its position in
  the mock.

`run` is the number of correct outcomes at the end of that list. From it:

| Standing | Condition | Counts as |
|---|---|---|
| NEW | no outcomes | 0 |
| WEAK | last outcome wrong (`run` = 0) | 0 |
| SHAKY | `run` = 1 | 0.5 |
| SECURE | `run` >= 2 | 1 |

`percent = round(100 * (secure + 0.5 * shaky) / topics)`, and 0 when the exam has no
topics. Mock answers count as evidence for a topic whichever exam the mock was for.

This is a calculation over data the app already stores. It reads no clock and writes
nothing. It does not model forgetting: the study plan already puts every started topic's
next review before its exam.

### API

`GET /api/courses/{courseId}/readiness` returns one entry per exam whose date is today or
later, ordered by date then id:

```json
[{
  "examId": 3,
  "percent": 68,
  "topics": 40, "secure": 22, "shaky": 10, "weak": 5, "notStarted": 3,
  "weakest": [{
    "conceptId": 91, "name": "fork() semantics",
    "lectureId": 7, "lecture": "lec07.pdf", "lectureTitle": "Processes",
    "sourcePages": "12,13", "standing": "WEAK", "attempts": 4, "correct": 1
  }],
  "mocks": 2,
  "lastMock": { "id": "uuid", "finishedAt": "2026-11-20T19:02:11Z", "correct": 14, "total": 20, "percent": 70 }
}]
```

`weakest` holds at most 5 topics: WEAK before SHAKY, then lower accuracy first, then more
attempts first, then concept id. `attempts` and `correct` count outcomes. `lastMock` is
null until a mock is saved. The endpoint is read-only and does not run the exam planner.

### Where it shows

- Dashboard, lead exam: a readiness figure in the plan section with a four-part bar
  (secure, shaky, weak, not started; never colour alone), and the peach "Work on these
  next" card lists that exam's `weakest` topics, titled with the exam's name. With no exam
  ahead the card stays course-wide as today.
- Dashboard, other exams: "NN% ready" on each exam's line.
- One disclosure, "How this is worked out", states the rule in two sentences.

## 2. Timed mock exam

### What the student does

1. Opens "Mock exam" (a third Practice mode, also a button on the dashboard's exam card)
   and picks the exam. The setup shows what it covers, a question count (default 20,
   capped at the pool) and a time limit in minutes (default 1.5 minutes a question,
   rounded up; both pre-filled from that exam's last mock).
2. Sits it under exam conditions: one question at a time, free movement back and forth,
   answers can change, no feedback, a countdown, a numbered navigator that shows what is
   answered. "Finish exam" asks once when questions are unanswered. At zero it finishes
   by itself.
3. Marks the written answers: each shows the model answer and rubric, and the student
   says right or wrong. No model call is made, so a mock costs nothing and works offline.
4. Sees the result: score, time used, each lecture weakest first, every missed question
   with its explanation, and the exam's readiness after the mock.

### Rules

- Questions come only from the exam's lectures, ACTIVE only, dealt round-robin across
  topics in shuffled order, so no topic gets a second question before every topic has
  one. The draw is a pure function in the browser, as the quiz's is.
- The countdown is derived from a stored deadline (`startedAt + minutes`), so a reload or
  a closed tab does not stop the clock. The run in progress lives in `localStorage` under
  `studyos.mock.{examId}`.
- Unanswered questions are wrong. Multiple choice is marked in the browser against the
  answer keys fetched when the mock starts, and marked again by the server on save.
- A mock records no study attempt and moves no review date. It feeds readiness only.

### API

`PUT /api/exams/{examId}/mocks/{mockId}`, where the browser chooses `mockId` (a UUID):

```json
{ "startedAt": "2026-11-21T18:00:00Z", "finishedAt": "2026-11-21T18:27:40Z", "minutes": 30,
  "answers": [ { "questionId": 501, "picked": 2, "text": null, "correct": null },
               { "questionId": 502, "picked": null, "text": "…", "correct": true } ] }
```

Answers are in exam order. Response: `{ id, examId, startedAt, finishedAt, minutes, total,
correct, percent }`.

- The exam must belong to the caller (404 otherwise). Every question must belong to the
  exam's course (400 otherwise). 1 to 200 answers, no question twice, `minutes` 1 to 600,
  `text` at most 8000 characters, `finishedAt` not before `startedAt`.
- Multiple choice: `correct = picked != null && picked == correctIndex`; the client's
  flag is ignored. Short answer: `correct` is the student's own mark, and null is wrong.
- A `finishedAt` later than the server's clock is stored as the server's clock.
- **Replay-safe.** A second PUT with an id already saved for that exam returns the saved
  mock unchanged. An id that exists under another exam or account answers 404.

`GET /api/exams/{examId}/mocks` lists that exam's mocks, newest first, in the same shape.

`GET /api/courses/{courseId}/reviews` returns the review (`{id, correctIndex, modelAnswer,
rubric, explanation, optionExplanations, diagram}`) of every ACTIVE question in the
course, ordered by id, in one response. The mock, the offline quiz and offline study all
mark from it.

### Storage (Flyway V6, re-runnable)

- `mock_exam`: `id UUID PK`, `exam_id` (FK, ON DELETE CASCADE), `started_at`,
  `finished_at`, `minutes`, `total`, `correct`, `created_at`.
- `mock_answer`: `id`, `mock_exam_id` (FK, CASCADE), `question_id` (FK, CASCADE),
  `position`, `picked`, `answer_text`, `correct`.
- `attempt.client_id UUID NULL` with a unique index (section 3).

Deleting an exam, a lecture or a course must still work: the cascades cover the new rows.

## 3. Offline and phone mode

### What works with no connection

- The app opens: the shell (HTML, JS, CSS, fonts, icons) comes from a service worker.
- Every page the student has opened before shows its last saved copy, marked as saved.
- Today's study queue: answering, marking, and moving on. Multiple choice is marked in
  the browser. A written answer shows the model answer and the student marks it.
- Quizzes and mock exams, start to finish.
- Answers wait in an outbox and are sent, in order, when the connection returns.

What does not: uploads, generating questions, editing courses and exams, overriding a
verdict, reporting a question. Those say they need a connection.

### Server changes

- `GET /api/study/queue?courseId=` returns `{ "day": "2026-11-21", "questions":
  [QuestionView] }`: today's due topics in the order `/api/study/next` would ask them,
  one question each (the one `next` would pick). It runs the planner's `ensureToday` as
  `next` does. Empty list when nothing is due.
- `POST /api/study/answer` accepts two optional fields:
  - `clientId` (UUID). When an attempt with that id already exists for the caller, the
    saved result is returned and nothing is written. This makes a retried or replayed
    answer safe. Two racing replays must end with one attempt.
  - `selfCorrect` (boolean). On a short-answer question it records the student's own
    mark with no model call: verdict CORRECT or INCORRECT, score 1 or 0, no feedback, no
    grader verdict (so the grader-agreement figure is untouched), schedule applied.
    Ignored on multiple choice.
- Attempts are dated when the server receives them. A late sync schedules from the day
  it arrives.

### Browser pieces (`frontend/src/offline/`)

| Module | Job |
|---|---|
| `store` | Key-value persistence: IndexedDB in the browser, an in-memory map in tests |
| `connection` | One cell: `online`, `offline` or `waking`, fed by request outcomes, the browser's online/offline events and a `/api/ping` poll while not online |
| cached reads (in `api.ts`) | A GET saves its answer. Failing, it returns the saved copy. With a saved copy it waits for the network only briefly, returns the copy, and announces the fresh answer when it lands |
| `outbox` | A persistent, ordered queue of writes with replay. One drain at a time. Stops on a network failure or a 401, drops a write the server refuses (4xx) and says so |
| `pack` | Saves what a course needs offline: overview, lectures, exams, readiness, dashboard, quiz list, quiz progress, all reviews, today's queue. Refreshed when a course is opened online and the saved pack is over an hour old or the bank changed |
| service worker | Precaches the shell, serves hashed `/assets/` cache-first, answers navigations with the cached shell, and never touches `/api/` |

Rules that keep it safe:

- Saved data is keyed by username and cleared on sign-out and when another user signs in.
- A failed `/api/auth/me` is "signed out" only on a real 401. A network failure, a
  timeout or a 5xx with a remembered user opens the app on saved data.
- The CSRF token is read from the cookie when a queued write is sent, never stored.
- Only replay-safe writes are queued: study answers (`clientId`), quiz progress (a PUT
  of the whole run; the newest queued copy replaces older ones), mock results (PUT by
  id).
- The service worker is registered in production builds only.

### Phone

Installable (manifest, 192 and 512 PNG icons, maskable icon, Apple touch icon, theme
colours for both themes). Every screen is usable at 375 px wide: no sideways page
scroll, the mock exam's timer in the top bar, safe-area insets, `dvh` in place of `vh`
where a full-height box sits under the browser's bar. Controls a thumb uses often are at
least 44 px.

## 4. Faster first load

Measured cause: the free host stops the service after 15 idle minutes and takes 82 to
112 seconds (median 93) to wake it. A warm visit is under a second. The bundle is not the
problem: 114 kB gzipped loads eagerly and the diagram and photo libraries are already
lazy.

| Change | Effect |
|---|---|
| **Keep-awake.** The server requests its own public `/api/ping` every 10 minutes inside a configured daily window (default 07:00 to 01:00, 18 hours, about 558 instance hours a month against the plan's 750). Off when no public URL is configured, so off locally and in tests | No wake-up wait inside the window |
| **Service worker shell** (section 3) | A returning visitor sees the app and saved data at once, even while the server wakes |
| **Waking state.** Requests time out, the app says "Waking the server" and keeps retrying, and a signed-in user is never dropped to the sign-in form by a slow start | No blank page, no hung tab |
| **Class-data-sharing archive** built in the Docker image (extract the jar, train with no database) | About half the JVM's share of a wake (264 s to 113 s at 0.1 CPU in a test container) |
| **Cache headers.** `/assets/**` is `public, max-age=31536000, immutable`; `index.html`, the service worker and the manifest are `no-cache` | A repeat visit downloads nothing |
| **Boot shell.** `index.html` paints a skeleton before any script runs, and the auth gate shows a skeleton, not nothing | No blank first paint |
| **Database idles.** Pool of 5 with no minimum idle connections, and the session cleanup runs hourly, not every minute | The database can sleep while the server stays awake, so keep-awake does not burn the database's free compute |

Not done, because measurement showed no gain: server-side compression (the host's edge
already sends Brotli), route-level code splitting (React itself is 52% of the entry),
font preloads, Hibernate boot flags.

## Paradigm per unit

- Backend domain calculations (`readiness`, mock scoring, the keep-awake window test):
  FP. Pure static functions over records, tested without Spring.
- Backend controllers, services, repositories, entities, the scheduled pinger: OOP
  interaction layer, in the existing style.
- Frontend logic modules (`mock.ts`, outbox queue operations, cache policy, readiness
  wording): FP.
- Frontend connection state, timers, pages: FRP in the React idiom (a cell read through
  `useSyncExternalStore`, effects with teardown, time derived from a deadline).

## Out of scope

Reviewing a past mock question by question, cross-device resume of a mock in progress,
offline uploads, push notifications, and new screenshots for the README.

## As built

Written on 2026-11-29, after the branch was built, reviewed and fixed. The design above is
left as it was. This section lists where the result differs from it, and why.

### Readiness

- The rule and the endpoint are as designed.
- The shaky part of the bar is striped green on the track colour, not a new colour. The
  design system already had a green and a track, and stripes tell shaky from secure without
  a second colour.
- The "Work on these next" card keeps its skeleton until both the nearest exam and its
  readiness are known. Otherwise it would open course-wide and then change to the exam's
  list.
- Only the nearest exam has a "Take a mock exam" button, in its readiness block. Other
  exams are picked on the mock exam's setup.

### Mock exam

- The run in progress is stored under `studyos.mock.{username}:{examId}`, not
  `studyos.mock.{examId}`, so it is kept per account like the rest of the saved data. It is
  cleared when the account signs out.
- "Finish exam" asks every time it is pressed while a question is blank, not once per
  sitting. The question goes away by itself when an answer leaves none blank.
- A sitting shows only the question's kind (pick or write), not its topic, lecture or
  slides, and has no shortcut to the slide. A slide citation points at the answer, which
  exam conditions rule out. The quiz still shows them.
- Keys in a sitting: 1 to 9 pick an option, Enter goes to the next question, and pressing a
  picked option again takes the pick back, so a question can be left blank.
- Written answers are marked one at a time, and the result is saved as soon as the last is
  marked. A mark cannot be changed after that.
- The top bar is sticky, so the clock stays in view under a long question on a phone. On
  screens up to 900 px wide the navigator sits under the question, and an "All questions"
  button in the bar takes the caret to it.
- A new mock's setup is pre-filled from the mock just sat, without waiting for the list of
  mocks.
- A mock draws only from questions whose answer key is saved, and does not start when none
  is. A restored sitting missing a key marks that question wrong and says its answer could
  not be loaded.
- The result shows the browser's score. The server marks the multiple choice again when it
  saves, but its score is not compared with the browser's or shown.
- The server refuses two more things with a 400 and a sentence: a `startedAt` before 1970
  (a later one is still saved, so a device whose clock was never set keeps its mock), and
  an answer text holding a null character, which Postgres cannot store.

### Study answers on the server

- `POST /api/study/answer` turns down, with a 400 and a sentence, before any model call and
  before anything is stored: written text over 8000 characters, blank text with no mark,
  text with no option on a multiple-choice question, an option on a written question, and a
  null character in the text. These used to be 500s, and an offline client sends a 5xx
  again for ever, so none may be one. A replay of a `clientId` already saved still gets its
  stored result first.
- Override and self-grade answer 409 with a sentence where they used to raise a 500: an
  override of a PENDING attempt, a self-grade of a marked one, and either on an attempt
  that is not its topic's newest.
- Whose replayed answer or mock it is gets decided from one read. Before, a copy that lost a
  race between two reads could get a 404; now every copy gets 200 and the saved result.
- The study day has its own zone, which the design did not have. `app.zone` (`APP_ZONE`)
  names it; blank means the machine's zone. Render's clock is UTC, so without it the day
  turned over in the Pacific afternoon and an exam left the readiness figure on its own
  afternoon. `render.yaml` sets `America/Los_Angeles`. `docker-compose.yml` does not set it,
  so a compose run still counts days in UTC.

### Offline

- The pack differs from the design's list. It does not refetch the overview, it adds the
  mocks of each exam ahead, a pack made on an earlier day is due, and no pack runs while any
  write waits in the outbox. Each read has a 60 s limit, and a failed pack is not retried
  until the next trigger. A pack read that runs past its limit fails quietly, without
  telling the connection the server is waking, so it cannot start the same pack over and
  over.
- `api.studyQueue` reads only the saved copy. Fetching the queue is the pack's job, so the
  server's queue can never list again a topic answered offline.
- A study answer's `clientId` is per answer (question, pick and text), not per question. An
  answer whose POST is lost online is marked on the device and queued under the same id,
  instead of asking the student to retry.
- A multiple-choice or self-marked answer uses the ordinary 20 s write limit, not the
  grader's 120 s.
- A 5xx counts as a reason to fall back to saved data on study and the quiz, as it already
  did for saved reads. A 4xx never falls back.
- Saved mode on the study page holds while any course's study answers are unsynced, not only
  this course's.
- Quiz progress is not a cached read in the design's sense. It waits for the server in full,
  because another device may have moved the run on, and falls back to the saved run only
  when the request fails or the server is already known not to answer. Pages that opened on
  a saved copy take a fresher one when it lands (the quiz, the bank, the study page's
  lectures, the mock page's questions and exams). The mock setup's list of mocks, the mock
  page's "up from NN%" figure and the bulk reviews do not, on purpose: each would overwrite
  something the page needs to keep.
- Reporting a question is turned off with a reason while not online. The study page has no
  Report control, so this applies on the quiz.
- The outbox does not drop a write on its first 403. A missing CSRF cookie at a cold start
  produced one and lost answers, so it asks `GET /api/auth/me`, which plants the cookie, and
  sends once more. A second 403 is a refusal.
- The outbox sets aside a write the server keeps failing on. After 3 server errors of its
  own (a 5xx other than 502, 503 or 504) to the same write, while `GET /api/auth/me` still
  answers 2xx, the write is kept on the device but taken out of the line, so the writes
  behind it can go. The banner offers "Try again", which sends each one once more. Without
  this, one write the server could never take would hold every answer behind it for ever.
  An outage, a timeout or a 502, 503 or 504 sets nothing aside.
- A 2xx counts as the server taking a queued write only when it is JSON, or an empty 204 to
  a DELETE. Anything else, such as an HTML page from a proxy, leaves the write queued.
- Whichever tab sends a queued write tells the other tabs over a BroadcastChannel, so the
  page that queued it hears how it ended.
- The written-answer boxes stop at 8000 characters, the server's limit, and a longer text
  is cut to that before it is sent or queued.
- Sign-out asks first when writes are waiting, because it deletes them. It takes effect in
  the browser at once. A sign-out the server could not be told of is remembered in
  `localStorage` (`studyos.signout`) and sent when the server can be reached, and nobody is
  signed in on that browser meanwhile.
- An account other than the one the browser last showed (`studyos.lastUser`) lands on the
  home page when it signs in, so it never sees a page opened under another account.
- A new build never reloads an open page. The design said only that navigations get the
  cached shell. As built, a navigation gets the newest installed build's shell from that
  build's cache, the page that is open keeps its build, and a waiting worker takes over only
  when the one open page already runs its build. If an old page then fails to load a lazy
  file, the banner offers "Reload". A reload made straight after a deploy can still open
  the old build, because that is when the browser first hears of the new worker; the next
  load opens the new one.
- The connection banner's text that a screen reader hears is a separate status region that
  is always on the page and says "Answers waiting to sync." with no count, so it is not read
  out again for every answer.

### Faster first load

- Keep-awake cannot start a stopped service, so "no wake-up wait inside the window" holds
  only once the service is up. `.github/workflows/uptime.yml` requests `/api/ping` at 14:10
  and 15:10 UTC each day, one of which is 07:10 Pacific in either season. That is best
  effort, because GitHub runs schedules late and can skip them.
- The window accepts `24:00` as an end, so `00:00-24:00` keeps the service up all day, at
  about 744 of the 750 free hours in a 31-day month. The setting is three environment
  variables: `KEEP_AWAKE_URL` (which wins over Render's `RENDER_EXTERNAL_URL`),
  `KEEP_AWAKE_WINDOW` and `KEEP_AWAKE_ZONE`.
- The class archive saves about a third of a start, not half. At a quarter of a CPU and
  512 MB the whole process took a median of 45 s with it and 73 s without. Spring's
  "Started in" line suggests more, but it leaves out the seconds the JVM spends reading the
  archive. It has not been measured on Render.
- The archive is trained with `-XX:MaxRAM=512m`, so a large build machine sizes the heap as
  the small host does, and the build ends with a `-Xshare:on` check, because an archive the
  JVM refuses is otherwise skipped without a word.
- The page, `/sw.js` and the manifest are validated by an `ETag` that is a hash of the
  file, with no `Last-Modified`. A file's date in the image is the build time, so after a
  rollback a browser holding the newer page would have been told nothing changed.
- The icons are cached for a day as `private`, because their responses still plant the
  sign-in's CSRF cookie. Files under `/assets` no longer plant it.

### Known gaps

- In a mock exam at 375 px, pressing Enter to move on while the caret is still on the
  prompt and the page is scrolled down does not bring the next question into view. Tapping
  Next question, Previous or the navigator does. The prompt is the same element for every
  question and already has the caret, so moving the caret to it does nothing.
- A sign-out request already on its way when another tab signs in could still end the new
  session.
- A connection that keeps flipping between online and waking can start a pack again on
  each return; there is no back-off.
- Not checked: a real iPhone or an installed app, a screen reader, two real browser tabs for
  the outbox messages, and any of the faster-first-load changes on Render itself.
