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
