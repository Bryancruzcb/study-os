package com.studyos.auth;

import com.studyos.domain.Attempt;
import com.studyos.domain.Course;
import com.studyos.domain.Exam;
import com.studyos.domain.Material;
import com.studyos.domain.MockExam;
import com.studyos.domain.Question;
import com.studyos.repo.AttemptRepo;
import com.studyos.repo.CourseRepo;
import com.studyos.repo.ExamRepo;
import com.studyos.repo.MaterialRepo;
import com.studyos.repo.MockExamRepo;
import com.studyos.repo.QuestionRepo;
import java.util.Optional;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import org.springframework.web.server.ResponseStatusException;

/**
 * The one place that decides whether a row belongs to the signed-in account. Every controller calls it
 * first, before acting on an id it was sent. Someone else's row answers exactly like a row that does not
 * exist, with a 404, so trying ids reveals nothing about other accounts.
 */
@Component
public class Owned {
    private final CourseRepo courses;
    private final QuestionRepo questions;
    private final AttemptRepo attempts;
    private final ExamRepo exams;
    private final MaterialRepo materials;
    private final MockExamRepo mockExams;

    public Owned(CourseRepo courses, QuestionRepo questions, AttemptRepo attempts, ExamRepo exams,
                 MaterialRepo materials, MockExamRepo mockExams) {
        this.courses = courses;
        this.questions = questions;
        this.attempts = attempts;
        this.exams = exams;
        this.materials = materials;
        this.mockExams = mockExams;
    }

    public Course course(Long ownerId, Long courseId) {
        return found(courses.findByIdAndOwnerId(courseId, ownerId));
    }

    public Question question(Long ownerId, Long questionId) {
        return found(questions.findByIdAndConceptCourseOwnerId(questionId, ownerId));
    }

    public Attempt attempt(Long ownerId, Long attemptId) {
        return found(attempts.findByIdAndQuestionConceptCourseOwnerId(attemptId, ownerId));
    }

    public Exam exam(Long ownerId, Long examId) {
        return found(exams.findByIdAndCourseOwnerId(examId, ownerId));
    }

    public Material material(Long ownerId, Long materialId) {
        return found(materials.findByIdAndCourseOwnerId(materialId, ownerId));
    }

    /**
     * The answer this account already saved under an id its browser chose, or empty when the id is new.
     * An id that another account's answer holds is a 404: it can never be saved here, and the other
     * account's answer must not come back in its place.
     *
     * <p>One read decides all three. Two reads, one for "mine" and one for "anyone's", let a second copy
     * of the caller's own answer commit between them, and that copy was then answered 404 though it was
     * saved.
     */
    public Optional<Attempt> attemptByClientId(Long ownerId, UUID clientId) {
        Optional<AttemptRepo.Held> held = attempts.findHeldByClientId(clientId);
        if (held.isPresent() && !ownerId.equals(held.get().getOwnerId())) throw notFound();
        return held.map(AttemptRepo.Held::getAttempt);
    }

    /**
     * The mock already saved under an id for this exam of this account, or empty when the id is new.
     * An id saved under any other exam, the account's own or someone else's, is a 404. One read decides
     * it, for the same reason as an answer's id.
     */
    public Optional<MockExam> mock(Long ownerId, Long examId, UUID mockId) {
        Optional<MockExamRepo.Held> held = mockExams.findHeldById(mockId);
        if (held.isPresent() && !isThisExamOf(held.get(), ownerId, examId)) throw notFound();
        return held.map(MockExamRepo.Held::getMock);
    }

    private static boolean isThisExamOf(MockExamRepo.Held held, Long ownerId, Long examId) {
        return ownerId.equals(held.getOwnerId()) && examId.equals(held.getExamId());
    }

    private static <T> T found(Optional<T> row) {
        return row.orElseThrow(Owned::notFound);
    }

    private static ResponseStatusException notFound() {
        return new ResponseStatusException(HttpStatus.NOT_FOUND);
    }
}
