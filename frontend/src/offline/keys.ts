/* The key of every saved read: the address it is fetched from. api.ts fetches with these and a
   page listens with them (offline/fresh.ts), so the two cannot drift apart. They live here, not
   in api.ts, because page tests replace that module whole. */
export const readKeys = {
  overview: () => '/api/courses/overview',
  dashboard: (courseId: number) => `/api/dashboard?courseId=${courseId}`,
  lectures: (courseId: number) => `/api/courses/${courseId}/lectures`,
  exams: (courseId: number) => `/api/courses/${courseId}/exams`,
  quiz: (courseId: number) => `/api/courses/${courseId}/quiz`,
  quizProgress: (courseId: number) => `/api/courses/${courseId}/quiz/progress`,
  bank: (courseId: number) => `/api/courses/${courseId}/bank`,
}
