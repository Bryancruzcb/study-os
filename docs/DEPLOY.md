# Deploying the live demo

The live demo is one Docker image on Render's free plan, with its database on Neon's free plan.
The image serves the React page and the API from the same address. The deployed copy has its
own empty database, so nothing in it touches the copy on your own machine.

The public demo is at https://study-os-7o9j.onrender.com. Sign-up still needs the invite
code from that service's Render Environment tab (see §4).

Everyone who uses the demo has their own account, and an account sees only its own courses.
Uploads and short-answer grading spend Anthropic credit, so creating an account needs an invite
code. You share the code inside the link, so a friend never has to type it.

## 1. Database (Neon)

1. Sign in at neon.tech and create a project. Choose the AWS US West (Oregon) region, the
   same region as Render's default, so the app and the database are close together.
2. Open **Connect**. Neon shows a URL like this:
   `postgresql://neondb_owner:PASSWORD@ep-example-123456.us-west-2.aws.neon.tech/neondb?sslmode=require`
3. Split that URL into the three values Spring reads:
   - `SPRING_DATASOURCE_URL`: `jdbc:postgresql://ep-example-123456.us-west-2.aws.neon.tech/neondb?sslmode=require`
   - `SPRING_DATASOURCE_USERNAME`: `neondb_owner`
   - `SPRING_DATASOURCE_PASSWORD`: the password from the URL

You do not need to create any tables. Flyway applies V1 on an empty database; an existing database is baselined and left as-is.

## 2. API key with a spending cap (Anthropic)

Use a separate key for the demo. Then you can cap what the demo spends, and revoke the key
without breaking your local copy.

1. In the Claude Console, open **Settings > Workspaces** and create a workspace named
   `study-os-demo`.
2. On that workspace's **Limits** tab, set a monthly spend limit, for example $5. When the
   limit is reached, API calls fail with a 429 error and stop costing money.
3. Create an API key inside that workspace. Copy it now, because the Console shows it once.

Ingesting a lecture and generating more questions use `claude-opus-5-5`. Grading short
answers, and naming lectures uploaded before titles existed, use `claude-sonnet-5-5`, which
costs half as much per token.

The server logs the tokens each call was billed for. One upload was measured on 2026-11-21:
a 56-page deck used 94,791 input and 17,144 output tokens for 7 concepts and 34 questions,
which works out to $0.72. Grading one short answer used 786 input and 123 output tokens, or
$0.003. The dollar figures are those token counts at list prices: $4 and $20 per million
input and output tokens for `claude-opus-5-5`, $2 and $10 for `claude-sonnet-5-5`. They
come from one deck and one answer, so read them as a guide. A deck's input grows with its
page count, at about 1,700 tokens a page here. Its output grows with how many questions the
slides support, and it includes the model's thinking, which varies from run to run. Every
account spends from this one key, so the spend limit covers all of them together.

To see what a call really cost, read the server log (the **Logs** tab on Render). Every
Claude call writes one line with the tokens it was billed for:

    claude usage call=extract model=claude-opus-5-5 input_tokens=... output_tokens=... cache_write_tokens=... cache_read_tokens=... stop_reason=end_turn

`call` is `extract` for an upload, `generateMore`, `grade` or `nameLecture`. Multiply each
count by that model's current price per million tokens, divide by a million, and add them
up. A call that fails before its response is complete writes no line, so the log can come
in under the bill.

To change a model without a code change, set `APP_MODEL_GENERATION` or `APP_MODEL_GRADING`
on the Render service.

## 3. Web service (Render)

1. Sign in at render.com with GitHub and give Render access to the `study-os` repository.
2. Select **New > Blueprint** and pick the repository. Render reads `render.yaml`.
3. Enter the values it asks for: the three `SPRING_DATASOURCE_*` values and
   `ANTHROPIC_API_KEY`. Render generates `APP_INVITE_CODE` itself.
4. Select **Apply**. The first build takes several minutes, because it installs the frontend
   and the Maven dependencies from scratch.
5. When the deploy is live, open the service's URL. The sign-in form should appear.

After this, every push to `master` deploys again once CI passes.

## 4. Make your account, then share the link

1. In Render, open the service's **Environment** tab and copy `APP_INVITE_CODE`.
2. Open `https://study-os-7o9j.onrender.com/#invite=<the code>` (or
   `https://<your-service>.onrender.com/#invite=<the code>` for your own deploy) and create
   your own account.
3. Send your friends the same link. It opens on **Create account** with the invite code
   already filled in. Each friend picks a username and a password and starts with no courses.

The page removes the invite code from the address bar. After that, signing in needs only a
username and password.

## Things to know

- A free Render service stops after 15 minutes without traffic, and the next visit waits
  for it to start again. That wait was 82 to 112 seconds over 29 starts measured in
  November 2026, before the changes in "A faster first load" below. Keep-awake now stops
  the service from going idle between 07:00 and 01:00 Pacific time. Outside those hours the
  first page load after a quiet spell is still slow; later ones are not.
- The server's day is Pacific time, set by `APP_ZONE` in `render.yaml`. "The study day"
  below says what that changes.
- Sign-ins last 14 days and survive the service stopping, because sessions are stored in
  the database.
- A friend who forgets their password can reset it from the sign-in form. On the public host
  the invite code is required for the first step, the same gate as creating an account. There
  is no email: the page keeps a one-time code for that visit and then asks for a new password.
- To stop new sign-ups, change `APP_INVITE_CODE` in the Environment tab and save. Accounts
  that already exist keep working.
- On start, the server names lectures uploaded before lectures had titles, one short Claude
  call each, in the background. To skip that, add `TITLE_BACKFILL` set to `false` in the
  Environment tab.
- Upload a PDF, a PowerPoint (.pptx) or Word (.docx) file, an image, a saved web page or
  plain text, or drag several onto a course page. The server turns each into a PDF before
  extraction. HEIC photos, old .ppt/.doc files and spreadsheets are refused with a note on
  how to export them. The Docker image installs Carlito, Caladea and Liberation fonts so
  slides set in Calibri, Cambria, Arial or Times keep their layout when drawn.

## The study day

`APP_ZONE` names the time zone whose calendar the server uses for "today". `render.yaml`
sets it to `America/Los_Angeles`.

"Today" decides three things: which questions are due, whether an exam is still ahead or has
passed, and when a course's exam plan is worked out again. Render's own clock is UTC. On
that clock the day ends at 4 pm Pacific in winter and 5 pm in summer. So without `APP_ZONE`
an exam left the readiness figure and the mock exam page that afternoon on exam day, and
tomorrow's questions came due then too.

- **To change it,** edit the value in `render.yaml` and push to `master`. Use a zone name
  such as `America/New_York`, not an abbreviation such as `EST`.
- **Changing it moves the hour at which the study day turns over.** The day turns over at
  midnight in the zone you name. Everyone on the server shares that one zone, so pick the
  one most of its students live in.
- **Without it,** the server uses the zone of the machine it runs on. That is your own zone
  when you start the backend with Maven. Inside a container it is UTC, on Render and under
  `docker compose` alike. `docker-compose.yml` does not set `APP_ZONE`, so add it to the
  `app` service there if the day matters to you locally.
- A name the server does not know stops the start. The log says
  `app.zone must be a zone such as America/Los_Angeles but was ...`.

`APP_ZONE` and `KEEP_AWAKE_ZONE` are separate settings. The first is whose day it is. The
second is only the clock the keep-awake hours are read on.

## A faster first load

The server does four things about the wait for the first page. It keeps itself awake
during the day, it starts faster, it lets the database sleep while it stays awake itself,
and it lets the browser keep the files it already has. All four are on by default. This
section says what each one does and how to change it.

### Keep-awake

Inside a daily window the server requests its own `/api/ping` every 10 minutes through its
public address. Render counts that as traffic, so the service is never idle for 15 minutes
and does not stop. `/api/ping` does not touch the database.

- **The address.** Render sets `RENDER_EXTERNAL_URL` on every web service, and the server
  uses that. With no address keep-awake is off, which is the case on your own machine, under
  `docker compose` and in the tests. To use another address, such as a custom domain, set
  `KEEP_AWAKE_URL`.
- **The window.** `render.yaml` sets `KEEP_AWAKE_WINDOW` to `07:00-01:00` and
  `KEEP_AWAKE_ZONE` to `America/Los_Angeles`. The window is two 24-hour times. The start is
  inside it, the end is not, and an end earlier than the start runs through midnight. An
  end of `24:00` is the end of the day. Without the two variables the server uses
  `07:00-01:00` in UTC.
- **To change the hours,** edit the two values in `render.yaml` and push to `master`.
- **To turn it off,** set `KEEP_AWAKE_WINDOW` to a window with equal ends, such as
  `00:00-00:00`.
- **To never sleep,** set `KEEP_AWAKE_WINDOW` to `00:00-24:00`. Read the hour budget below
  first.

Keep-awake only keeps a running service running. It cannot start a stopped one, because a
stopped server runs nothing. The service stops about 15 minutes after the window ends at
01:00, and it stays stopped until a request from outside arrives.

So a request from outside is sent each morning. `.github/workflows/uptime.yml` asks for
`/api/ping` at 14:10 and at 15:10 UTC every day. One of those is 07:10 Pacific in summer
and the other is 07:10 Pacific in winter, because GitHub's schedule is in UTC and does not
follow daylight saving. That request starts the service, and keep-awake holds it up until
01:00.

The morning request is best effort. GitHub runs scheduled workflows late when it is busy,
often by several minutes and sometimes by much more, and it can skip a run. GitHub also
turns off schedules in a public repository that has had no activity for 60 days. On a
morning when the request is late or missing, the first visitor after 07:00 still waits for
one start.

A window of `00:00-24:00` is the only way to never sleep. The service is then never
stopped, so nothing has to wake it.

The hour budget: Render's free plan gives a workspace 750 instance hours a month, and a
service uses them while it is running. 18 hours a day is 558 hours in a 31-day month. That
leaves about 190 hours for visits outside the window, each of which keeps the service up
for at least 15 minutes. A window of `00:00-24:00` uses about 744 of the 750 hours in a
31-day month. That leaves 6 hours of slack, and nothing for a second free service in the
same workspace. Render's documentation says that a workspace with no hours left has its
free services suspended until the next month.

The 750 hours are shared by every free web service in the workspace. A second free service
that also stayed awake 18 hours a day would bring the total to 1,116 hours, which is over
the limit. Before you add one, shorten this window or put one of the two in another
workspace.

At start the log has one line, `keep-awake: https://... every PT10M, 07:00-01:00
America/Los_Angeles`. A request that fails writes one warning line, and the next one is
tried 10 minutes later.

### The class archive in the image

Most of a start on the free plan's small CPU is the JVM loading and checking classes. The
last stage of the `Dockerfile` unpacks the jar, starts the app once during the build with no
database, and saves the classes it loaded in `app.jsa` (Java calls this class-data sharing).
At a real start the JVM reads that file and skips most of that work.

Measured on 2026-11-29 in a container held to a quarter of a CPU and 512 MB, the same image
against the same database, on a laptop that was busy with other work:

| Start | Spring's "Started in" line | Whole process |
|---|---|---|
| With the archive (4 starts) | 30 to 35 s | 37 to 53 s, median 45 |
| Class sharing off, `-Xshare:off` (5 starts) | 64 to 128 s, median 67 | 67 to 131 s, median 73 |

The whole-process column is the fair one. Reading the archive costs the JVM a few seconds
before Spring begins, and "Started in" leaves those out. So the archive takes about a third
off a start, not the half the first column suggests. With the archive, 14,319 of the 18,612
classes a start loads came out of `app.jsa`. Render's share of a CPU is not a quarter of a
laptop core, so expect the proportion to carry over, not the seconds. It has not been
measured on Render.

Things to know about it:

- The archive is about 95 MB of the image, and the build takes about 20 seconds longer on a
  laptop.
- The JVM only takes an archive made by the same JVM, with the same flags, from the same
  files. The build makes it under the image's own `JAVA_TOOL_OPTIONS`. If you set
  `JAVA_TOOL_OPTIONS` on the host to something that changes how the JVM lays out memory,
  the app still starts, but without the archive, at the old speed, and it says nothing.
- To see whether a running service uses it, add ` -Xlog:cds` to `JAVA_TOOL_OPTIONS` (keep
  the three flags from the `Dockerfile`) and look for `Mapped dynamic region` in the first
  lines of the log. The build already checks this once: its last Java command asks for the
  archive with `-Xshare:on`, which refuses to start without it.
- The build starts the app with no database. The flags on that step turn off everything
  that asks the database a question at start (Flyway, Hibernate's look at the schema, the
  session tables). A later change that adds another such question will fail the build at
  that step, and needs its own flag there.

### Letting the database sleep

Neon stops a free database after five minutes with nothing using it, and starts it again on
the next connection. Keep-awake would defeat that if the server kept talking to the
database while nobody was using the app, so `application.yml` keeps it quiet:

- The connection pool holds at most 5 connections and keeps none open while idle. One that
  has not been used for two minutes is closed (`spring.datasource.hikari.maximum-pool-size`,
  `minimum-idle` and `idle-timeout`).
- Expired sign-ins are deleted once an hour, not once a minute
  (`spring.session.jdbc.cleanup-cron`). A sign-in still ends on time, because an expired one
  is refused when it is used. Only its row stays up to an hour longer.

So while nobody uses the app, the server asks the database nothing except that hourly
sweep. The first request after the database stopped waits for it to start again.

These settings are checked by the tests, but their effect on Neon has not been measured.
After a few days, look at the project's compute hours in the Neon console.

### What the browser keeps

The files under `/assets` have a hash of their contents in their names, so the server lets
any cache keep them for a year (`Cache-Control: public, max-age=31536000, immutable`). The
page itself, `/sw.js` and `/manifest.webmanifest` go out as `no-cache`: the browser keeps
them but asks each time whether they changed, and gets a short "not modified" answer when
they did not. The icons may be kept for a day by the visitor's own browser. Every `/api`
answer is still `no-store`.

The server answers "did it change?" for those three files from a hash of the file's
contents, sent as the `ETag` header. It does not send `Last-Modified` for them. A file's
date in the image is the time of the build, so a date cannot tell two builds apart safely:
after a rollback to an older build, a browser holding the newer page would be told nothing
had changed, and that page names scripts the older build does not have.

## Schema and backups

Hibernate no longer updates the schema on boot. Flyway applies
`backend/src/main/resources/db/migration/`. The first file is a baseline of the tables
that used to be created with `ddl-auto=update`.

- A new empty database (local compose, a fresh Neon project) runs V1 and is done.
- The existing demo database already has those tables. Flyway sees a non-empty schema
  with no history table, baselines it at version 1, and leaves the rows alone.
- What Hibernate built there differs from V1 in a few places, so V4 and V5 match it to
  V1. The stored lecture PDFs move out of Postgres large objects into the `material_pdf`
  row, and Hibernate's enum CHECK constraints go. A database V1 built is left as it is.
- Later schema changes are new `V2__...sql` files. Do not edit V1.

### Weekly dump

Workflow `.github/workflows/backup.yml` runs every Sunday. It no-ops until this
repository secret exists:

1. In Neon, copy the connection string (the `postgresql://...` URL, not the JDBC one).
2. GitHub → study-os → Settings → Secrets and variables → Actions → New repository secret.
3. Name `NEON_DATABASE_URL`, paste the URL.
4. Actions → Backup Neon → Run workflow, once, to confirm an artifact appears.

Restore on a throwaway database, never onto the live one first:

    pg_restore --no-owner --no-acl --dbname="$NEON_DATABASE_URL" studyos-YYYYMMDD.dump

Artifacts expire after 90 days.

### Uptime

`.github/workflows/uptime.yml` curls `https://study-os-7o9j.onrender.com/api/ping` every
six hours and waits through a free-tier cold start. A red run means the demo did not
answer 200 after about three minutes. The same workflow also runs at 14:10 and 15:10 UTC
each day as the morning wake described under "Keep-awake".

### Protect master

GitHub → Settings → Branches → Add branch protection rule for `master`: require the
`CI` workflow to pass, and disallow force pushes. Render already waits on checks;
protection stops a push that skipped them.
