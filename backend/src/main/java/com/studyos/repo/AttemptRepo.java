package com.studyos.repo;

import com.studyos.domain.Attempt;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import com.studyos.domain.Verdict;
import org.springframework.data.jpa.repository.Query;

public interface AttemptRepo extends JpaRepository<Attempt, Long> {
    Optional<Attempt> findTopByQuestionIdOrderByCreatedAtDesc(Long questionId);
    List<Attempt> findByQuestionConceptId(Long conceptId);
    Optional<Attempt> findTopByQuestionConceptIdOrderByCreatedAtDesc(Long conceptId);
    Optional<Attempt> findByIdAndQuestionConceptCourseOwnerId(Long id, Long ownerId);
    // every attempt a grader judged in one account's courses, including the failures it recorded as PENDING
    List<Attempt> findByQuestionConceptCourseOwnerIdAndGraderVerdictIsNotNull(Long ownerId);

    // the concepts in a course with a graded answer; the caller passes PENDING, which grades nothing
    @Query("select distinct a.question.concept.id from Attempt a"
        + " where a.question.concept.course.id = ?1 and a.verdict <> ?2")
    List<Long> findGradedConceptIdsByCourseId(Long courseId, Verdict notGraded);
    void deleteByQuestionConceptMaterialId(Long materialId);

    // The answer saved under a browser's id, whoever saved it, and the account its course belongs to.
    // One read on purpose: whether the id is free, the caller's or someone else's is decided from it alone.
    @Query("select a as attempt, o.id as ownerId from Attempt a join a.question.concept.course c"
        + " left join c.owner o where a.clientId = ?1")
    Optional<Held> findHeldByClientId(UUID clientId);

    interface Held {
        Attempt getAttempt();
        Long getOwnerId();
    }

    // Every answer in a course as the readiness figure reads it: which topic, when, and how it was
    // judged. Four columns a row, so a course's whole history is one light read and not a query per topic.
    @Query("select a.question.concept.id as conceptId, a.id as attemptId, a.createdAt as createdAt,"
        + " a.verdict as verdict from Attempt a where a.question.concept.course.id = ?1")
    List<TopicAttempt> findTopicAttemptsByCourseId(Long courseId);

    interface TopicAttempt {
        Long getConceptId();
        Long getAttemptId();
        Instant getCreatedAt();
        Verdict getVerdict();
    }
}
