package com.studyos.readiness;

import com.studyos.domain.Exam;
import com.studyos.domain.QuestionStatus;
import com.studyos.repo.AttemptRepo;
import com.studyos.repo.ConceptRepo;
import com.studyos.repo.ExamRepo;
import com.studyos.repo.MockAnswerRepo;
import com.studyos.repo.MockExamRepo;
import com.studyos.repo.QuestionRepo;
import java.time.Clock;
import java.time.LocalDate;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Gathers what the readiness calculation needs for one course and hands it over. The reads are a fixed
 * handful however many topics the course has: the exams, their lecture links, the concepts, which of
 * them can still be asked, the study answers, the mock answers and the mocks. It writes nothing and
 * does not run the exam planner, so reading the figure never moves a due date.
 */
@Service
public class ReadinessService {
    private final ExamRepo examRepo;
    private final ConceptRepo conceptRepo;
    private final QuestionRepo questionRepo;
    private final AttemptRepo attemptRepo;
    private final MockExamRepo mockExamRepo;
    private final MockAnswerRepo mockAnswerRepo;
    private final Clock clock;

    public ReadinessService(ExamRepo examRepo, ConceptRepo conceptRepo, QuestionRepo questionRepo,
                            AttemptRepo attemptRepo, MockExamRepo mockExamRepo, MockAnswerRepo mockAnswerRepo,
                            Clock clock) {
        this.examRepo = examRepo;
        this.conceptRepo = conceptRepo;
        this.questionRepo = questionRepo;
        this.attemptRepo = attemptRepo;
        this.mockExamRepo = mockExamRepo;
        this.mockAnswerRepo = mockAnswerRepo;
        this.clock = clock;
    }

    @Transactional(readOnly = true)
    public List<Readiness.ExamReadiness> forCourse(Long courseId) {
        LocalDate today = LocalDate.now(clock);
        List<Exam> exams = examRepo.findByCourseIdOrderByDateAscIdAsc(courseId);
        // with no exam today or later there is nothing to work out, and nothing more to read
        if (exams.stream().allMatch(exam -> exam.date.isBefore(today))) return List.of();

        Map<Long, Set<Long>> lecturesByExam = new HashMap<>();
        for (ExamRepo.ExamLecture link : examRepo.findLectureLinksByCourseId(courseId)) {
            lecturesByExam.computeIfAbsent(link.getExamId(), id -> new HashSet<>()).add(link.getLectureId());
        }
        Set<Long> askable = new HashSet<>(questionRepo.findConceptIdsByCourseIdAndStatus(courseId, QuestionStatus.ACTIVE));

        return Readiness.of(today,
            exams.stream()
                .map(exam -> new Readiness.ExamScope(exam.id, exam.date, lecturesByExam.getOrDefault(exam.id, Set.of())))
                .toList(),
            conceptRepo.findWithLectureByCourseId(courseId).stream()
                .map(concept -> new Readiness.Topic(concept.id, concept.name, concept.material.id,
                    concept.material.filename, concept.material.title, concept.sourcePages,
                    askable.contains(concept.id)))
                .toList(),
            attemptRepo.findTopicAttemptsByCourseId(courseId).stream()
                .map(answer -> new Readiness.StudyAnswer(answer.getConceptId(), answer.getAttemptId(),
                    answer.getCreatedAt(), answer.getVerdict()))
                .toList(),
            mockAnswerRepo.findTopicAnswersByCourseId(courseId).stream()
                .map(mark -> new Readiness.MockMark(mark.getConceptId(), mark.getMockId(), mark.getFinishedAt(),
                    mark.getPosition(), mark.getCorrect()))
                .toList(),
            mockExamRepo.findByExamCourseId(courseId).stream()
                .map(mock -> new Readiness.SavedMock(mock.id, mock.exam.id, mock.finishedAt, mock.correct, mock.total))
                .toList());
    }
}
