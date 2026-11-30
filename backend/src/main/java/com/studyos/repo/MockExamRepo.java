package com.studyos.repo;

import com.studyos.domain.MockExam;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;

public interface MockExamRepo extends JpaRepository<MockExam, UUID> {
    // newest first; two mocks finished in the same instant fall back to the order they were saved in
    List<MockExam> findByExamIdOrderByFinishedAtDescCreatedAtDescIdDesc(Long examId);

    // every mock sat for any of a course's exams, for the readiness figure
    List<MockExam> findByExamCourseId(Long courseId);

    // The mock saved under an id, whoever saved it, with its exam and the account that exam's course
    // belongs to. One read on purpose: whose the id is gets decided from it alone.
    @Query("select m as mock, m.exam.id as examId, o.id as ownerId from MockExam m join m.exam.course c"
        + " left join c.owner o where m.id = ?1")
    Optional<Held> findHeldById(UUID id);

    interface Held {
        MockExam getMock();
        Long getExamId();
        Long getOwnerId();
    }
}
