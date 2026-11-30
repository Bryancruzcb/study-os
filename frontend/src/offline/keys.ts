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
  readiness: (courseId: number) => `/api/courses/${courseId}/readiness`,
  /* an exam's saved mock exams, newest first */
  mocks: (examId: number) => `/api/exams/${examId}/mocks`,
  /* the key, model answer and explanation of every question in the course, in one answer */
  reviews: (courseId: number) => `/api/courses/${courseId}/reviews`,
  /* today's due questions, one per topic, in asking order */
  studyQueue: (courseId: number) => `/api/study/queue?courseId=${courseId}`,
}

/* A study answer waiting in the outbox. Its replace key names the course and the topic it
   answers, which the server's address for an answer does not, so the saved queue can leave that
   topic out until the server has the answer. The client id ends the key, so no answer ever
   replaces another. */
export const answerWrite = {
  kind: 'study-answer',
  key: (courseId: number, conceptId: number, clientId: string) => `answer:${courseId}:${conceptId}:${clientId}`,
  parse(key: string | null): { courseId: number; conceptId: number; clientId: string } | null {
    const match = /^answer:(\d+):(\d+):(.+)$/.exec(key ?? '')
    return match ? { courseId: Number(match[1]), conceptId: Number(match[2]), clientId: match[3] } : null
  },
}

/* A mock exam result waiting in the outbox goes by this replace key. It names the course as well
   as the exam and the mock, because the server's address for a mock does not, and the course is
   whose readiness has to be read again once the result is saved. */
export const mockWrite = {
  key: (courseId: number, examId: number, mockId: string) => `mock:${courseId}:${examId}:${mockId}`,
  parse(key: string | null): { courseId: number; examId: number; mockId: string } | null {
    const match = /^mock:(\d+):(\d+):(.+)$/.exec(key ?? '')
    return match ? { courseId: Number(match[1]), examId: Number(match[2]), mockId: match[3] } : null
  },
}
