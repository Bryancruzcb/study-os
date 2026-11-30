import { useCallback, useRef } from 'react'
import { api, type QuestionReview } from '../api'
import { byQuestion } from '../mock'

type Kept = { courseId: number; reviews: Promise<ReadonlyMap<number, QuestionReview>> }

/* The course's saved reviews, for a page that has to mark an answer when the server cannot be
   asked about that one question. They are read the first time one is needed and kept for the
   visit; a read that fails is made again the next time. The function it returns resolves to
   undefined when the question's review cannot be had, and never rejects. */
export function useSavedReviews(courseId: number): (questionId: number) => Promise<QuestionReview | undefined> {
  const kept = useRef<Kept | null>(null)
  return useCallback(async (questionId: number) => {
    if (kept.current?.courseId !== courseId) kept.current = { courseId, reviews: api.reviews(courseId).then(byQuestion) }
    const mine = kept.current
    try {
      return (await mine.reviews).get(questionId)
    } catch {
      if (kept.current === mine) kept.current = null
      return undefined
    }
  }, [courseId])
}
