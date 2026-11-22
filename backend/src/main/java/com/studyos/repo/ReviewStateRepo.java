package com.studyos.repo;

import com.studyos.domain.QuestionStatus;
import com.studyos.domain.ReviewState;
import java.time.LocalDate;
import java.util.List;
import java.util.Optional;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;

public interface ReviewStateRepo extends JpaRepository<ReviewState, Long> {
    Optional<ReviewState> findByConceptId(Long conceptId);
    // The study queue's due topics. Each comes with its concept, lecture and course in the same query:
    // left to the derived finder, every due topic was a select of its own. Two topics due on one day
    // keep concept order, so "next question" and "today's queue" read the same list every time.
    @Query("select rs from ReviewState rs join fetch rs.concept c join fetch c.material join fetch c.course"
        + " where c.course.id = ?1 and rs.dueDate <= ?2 order by rs.dueDate asc, c.id asc")
    List<ReviewState> findByConceptCourseIdAndDueDateLessThanEqualOrderByDueDateAsc(Long courseId, LocalDate date);

    // What the head figure, the tiles and the dashboard call "due today". The queue skips a
    // due concept with no ACTIVE question left, so a count that included one sat at 1 for
    // good after its last question was retired. Any status can be asked for; callers pass ACTIVE
    @Query("select count(rs) from ReviewState rs where rs.concept.course.id = ?1 and rs.dueDate <= ?2"
        + " and exists (select q from Question q where q.concept = rs.concept and q.status = ?3)")
    long countDueByConceptCourseIdWithQuestionStatus(Long courseId, LocalDate date, QuestionStatus status);

    // One row per day from `from` onwards that already has something scheduled. Ingest places a
    // whole payload from this single read; asking per candidate day would be a query per day.
    @Query("select rs.dueDate as dueDate, count(rs) as total from ReviewState rs"
        + " where rs.concept.course.id = ?1 and rs.dueDate >= ?2 group by rs.dueDate")
    List<DueDateCount> findDueDateCountsByConceptCourseIdAndDueDateGreaterThanEqual(
        Long courseId, LocalDate from);

    interface DueDateCount {
        LocalDate getDueDate();
        long getTotal();
    }

    // a course's whole schedule in the order its lectures produced the concepts, for the exam plan
    List<ReviewState> findByConceptCourseIdOrderByConceptIdAsc(Long courseId);
    void deleteByConceptMaterialId(Long materialId);
}
