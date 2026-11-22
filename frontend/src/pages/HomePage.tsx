import { useEffect, useLayoutEffect, useRef, useState, type DragEvent, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { api } from '../api'
import { messageOf } from '../errors'
import Icon from '../icons'
import { TINTS } from '../lectures'
import { plural } from '../plural'
import { ingestStatus } from '../uploads'
import { commonTerm } from './commonTerm'
import CourseActions from '../shell/CourseActions'
import { carriesFiles, useFileDragging } from '../shell/fileDrop'
import { HeroSkeleton } from '../shell/BootSkeleton'
import Loading, { SKELETON_DELAY_MS, SkBlock, SkLine } from '../shell/Loading'
import Nav from '../shell/Nav'
import PhotoChoice from '../shell/PhotoChoice'
import { useSkeletonDue } from '../shell/skeleton'
import { usePhotoQuestions, useUploads } from '../shell/uploadState'
import { dueSplit, useCourses } from '../shell/courses'

/* the six tints cycle by id, so courses made one after the other never share one */
const tint = (id: number) => `tint-${(id % TINTS) + 1}`

export default function HomePage() {
  const { courses: all, error, refresh } = useCourses()
  const navigate = useNavigate()
  const [creating, setCreating] = useState(false)
  const [name, setName] = useState('')
  const [term, setTerm] = useState('')
  const [saving, setSaving] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)
  const nameField = useRef<HTMLInputElement>(null)
  const newTile = useRef<HTMLButtonElement>(null)
  const uploads = useUploads()
  const asking = usePhotoQuestions()
  // a file drag over the page, and the tile it is over: each tile is a drop target, and the
  // page around them says where to drop
  const dragging = useFileDragging()
  const [over, setOver] = useState<number | null>(null)
  // the hero's skeleton keeps the same clock as the grid's below it
  const skeletonDue = useSkeletonDue(SKELETON_DELAY_MS)

  // a lecture that lands moves its course's counts on the tile
  const { landed } = uploads
  useEffect(() => {
    // refresh sets state only after its await; the rule cannot see through the callback
    // oxlint-disable-next-line react/set-state-in-effect
    if (landed > 0) void refresh()
  }, [landed, refresh])

  // the tile takes the drop itself and marks it handled, so the app-wide guard leaves it be
  function dropTarget(courseId: number) {
    return {
      onDragOver: (e: DragEvent<HTMLDivElement>) => {
        if (!carriesFiles(e)) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'copy'
        setOver(courseId)
      },
      // leaving for one of the tile's own children is still over the tile
      onDragLeave: (e: DragEvent<HTMLDivElement>) => {
        if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return
        setOver(current => (current === courseId ? null : current))
      },
      onDrop: (e: DragEvent<HTMLDivElement>) => {
        if (!carriesFiles(e)) return
        e.preventDefault()
        setOver(null)
        const files = Array.from(e.dataTransfer.files)
        if (files.length > 0) uploads.upload(courseId, files)
      },
    }
  }

  // the form is only reachable from the keyboard if opening it moves the caret inside,
  // and closing it has to hand the caret back rather than drop it on document.body
  const wasCreating = useRef(false)
  useLayoutEffect(() => {
    if (creating) {
      nameField.current?.focus()
      wasCreating.current = true
    } else if (wasCreating.current) {
      newTile.current?.focus()
      wasCreating.current = false
    }
  }, [creating])

  // archived courses leave the grid and the due totals and wait in their own list below
  const courses = all && all.filter(c => !c.archived)
  const archived = (all ?? []).filter(c => c.archived)
  const list = courses ?? []
  const due = list.reduce((n, c) => n + c.dueToday, 0)
  const newest = list[list.length - 1]
  const shared = commonTerm(list)

  function openForm() {
    // term seeded from the newest course rather than a literal that goes stale in a year
    setName('')
    setTerm(newest?.term ?? '')
    setCreateError(null)
    setCreating(true)
  }

  function closeForm() {
    setCreating(false)
    setName('')
    setTerm('')
    // the failure belonged to the form, so it goes with it
    setCreateError(null)
  }

  async function onCreate(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const n = name.trim()
    const t = term.trim()
    if (!n || !t || saving) return
    setSaving(true)
    setCreateError(null)
    try {
      const c = await api.createCourse(n, t)
      // an empty course has one useful next step, uploading a PDF, and that lives in the bank
      navigate(`/courses/${c.id}/bank`)
    } catch (err) {
      // the form stays open and keeps what was typed, so a failure costs a click
      setCreateError(messageOf(err))
    } finally {
      setSaving(false)
    }
  }

  const shown = error ?? createError

  return (
    <>
      <div className="wrap">
        <Nav />
        <header className="hero">
          {!courses && !error && skeletonDue && <HeroSkeleton />}
          {courses && courses.length > 0 && (
            <>
              <p className="eyebrow">{shared} · {plural(courses.length, 'course')}</p>
              <h1>{due} due today.</h1>
              <p className="lede">{dueSplit(courses)}.</p>
            </>
          )}
          {courses && courses.length === 0 && (
            <>
              <h1>{archived.length > 0 ? 'No active courses.' : 'No courses yet.'}</h1>
              <p className="lede">Add one below, then open it and drop in a lecture: PDF, slides, notes or photos.</p>
            </>
          )}
        </header>
      </div>
      <main className="wrap home">
        {shown && <p className="alert" role="alert">{shown}</p>}
        {!courses && !error && (
          <Loading what="courses">
            <SkLine w="short" tall />
            <div className="sk-grid">
              <SkBlock h="lg" />
              <SkBlock h="lg" />
              <SkBlock h="lg" />
            </div>
          </Loading>
        )}
        {courses && (
          <section className="courses">
            <div className="section-head">
              <h2>Courses</h2>
              {!creating && (
                <button ref={newTile} className="btn btn--secondary btn--micro" type="button" onClick={openForm}>
                  <Icon name="plus" size={16} />
                  New course
                </button>
              )}
            </div>
            {creating && (
              /* in flight, Escape would tear down the form the create is about to land on */
              <form className="new-course" onSubmit={onCreate}
                onKeyDown={e => { if (e.key === 'Escape' && !saving) closeForm() }}>
                <label className="field">
                  <span className="field-label">Name</span>
                  <input className="input" ref={nameField} value={name} disabled={saving}
                    onChange={e => setName(e.target.value)} />
                </label>
                <label className="field">
                  <span className="field-label">Term</span>
                  <input className="input" value={term} disabled={saving}
                    onChange={e => setTerm(e.target.value)} />
                </label>
                <span className="new-course-actions">
                  <button className="btn btn--micro" type="submit"
                    disabled={saving || !name.trim() || !term.trim()}>Create</button>
                  <button className="btn btn--secondary btn--micro" type="button" disabled={saving}
                    onClick={closeForm}>Cancel</button>
                </span>
              </form>
            )}
            {/* photos dropped on a tile ask here whether they are one lecture, naming the course */}
            {(all ?? []).filter(c => asking.includes(c.id)).map(c => (
              <PhotoChoice key={c.id} courseId={c.id} course={c.name} />
            ))}
            {(all ?? []).map(c => {
              const failed = uploads.standing(c.id).error
              return failed ? (
                <div key={c.id} className="alert ingest-alert" role="alert">
                  <p><strong>{c.name}</strong>{`\n${failed}`}</p>
                  <button type="button" className="btn btn--ghost btn--micro"
                    onClick={() => uploads.clearError(c.id)}>Dismiss</button>
                </div>
              ) : null
            })}
            <div className="grid">
              {courses.map(c => {
                const now = uploads.standing(c.id)
                const target = dragging && over === c.id
                return (
                  <div key={c.id} {...dropTarget(c.id)}
                    className={`tile${c.dueToday > 0 ? ' tile--due' : ' tile--quiet'}${target ? ' is-drop' : ''}`}>
                    <Link className="tile-main" to={`/courses/${c.id}/study`}>
                      <span className={`tile-wash ${tint(c.id)}`}>
                        <span className="tile-code">{c.name}</span>
                        {c.term !== shared && <span className="tile-term">{c.term}</span>}
                      </span>
                      <span className="tile-body">
                        {c.dueToday > 0
                          ? <span className="figure"><b>{c.dueToday}</b><span>due today</span></span>
                          : <span className="tile-idle">Nothing due</span>}
                        <span className="tile-counts">{plural(c.concepts, 'concept')} · {plural(c.questions, 'question')}</span>
                      </span>
                    </Link>
                    {/* always there, so the first update is read out; empty and hidden while idle */}
                    <p className="tile-ingest" role="status">{ingestStatus(now.phase, now.current, now.waiting)}</p>
                    {c.dueToday > 0 && (
                      <Link className="btn tile-study" to={`/courses/${c.id}/study`}>Study {c.dueToday}</Link>
                    )}
                    {target && (
                      <span className="tile-drop" aria-hidden="true">
                        <Icon name="upload" size={24} />
                        Drop to add to {c.name}
                      </span>
                    )}
                  </div>
                )
              })}
            </div>
          </section>
        )}
        {archived.length > 0 && (
          <section className="archived">
            <h2>Archived</h2>
            <ul className="archived-list">
              {archived.map(c => (
                <li key={c.id} className="archived-row">
                  <Link className="archived-name" to={`/courses/${c.id}/bank`}>{c.name}</Link>
                  <span className="count">{c.term} · {plural(c.concepts, 'concept')} · {plural(c.questions, 'question')}</span>
                  <CourseActions course={c} onArchived={refresh} onDeleted={refresh} />
                </li>
              ))}
            </ul>
          </section>
        )}
      </main>
      {/* a file drag anywhere but a tile says where it can go; the tile under the drag says the rest */}
      {dragging && over === null && list.length > 0 && (
        <p className="home-drop-hint" aria-hidden="true">
          <Icon name="upload" size={18} />
          Drop on a course to add a lecture
        </p>
      )}
    </>
  )
}
