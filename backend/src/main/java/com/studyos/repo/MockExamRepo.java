package com.studyos.repo;

import com.studyos.domain.MockExam;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;

public interface MockExamRepo extends JpaRepository<MockExam, UUID> {
    // newest first; two mocks finished in the same instant fall back to the order they were saved in
    List<MockExam> findByExamIdOrderByFinishedAtDescCreatedAtDescIdDesc(Long examId);

    // every mock sat for any of a course's exams, for the readiness figure
    List<MockExam> findByExamCourseId(Long courseId);

    // the mock saved under an id for one exam of one account; the same id anywhere else is not found
    Optional<MockExam> findByIdAndExamIdAndExamCourseOwnerId(UUID id, Long examId, Long ownerId);
}
