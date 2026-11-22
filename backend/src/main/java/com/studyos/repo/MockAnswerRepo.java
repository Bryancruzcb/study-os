package com.studyos.repo;

import com.studyos.domain.MockAnswer;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;

public interface MockAnswerRepo extends JpaRepository<MockAnswer, Long> {
    // Every mock answer to a question in a course as the readiness figure reads it, whichever exam
    // the mock was for: which topic, which mock and when it finished, where in the mock, and the mark.
    @Query("select ma.question.concept.id as conceptId, m.id as mockId, m.finishedAt as finishedAt,"
        + " ma.position as position, ma.correct as correct"
        + " from MockAnswer ma join ma.mockExam m where ma.question.concept.course.id = ?1")
    List<TopicMockAnswer> findTopicAnswersByCourseId(Long courseId);

    interface TopicMockAnswer {
        Long getConceptId();
        UUID getMockId();
        Instant getFinishedAt();
        Integer getPosition();
        Boolean getCorrect();
    }
}
