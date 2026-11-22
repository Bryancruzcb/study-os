package com.studyos.repo;

import com.studyos.domain.Exam;
import java.time.LocalDate;
import java.util.List;
import java.util.Optional;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;

public interface ExamRepo extends JpaRepository<Exam, Long> {
    // date order, and id to settle two exams on one day, so the nearest exam always comes first
    List<Exam> findByCourseIdOrderByDateAscIdAsc(Long courseId);
    Optional<Exam> findByIdAndCourseOwnerId(Long id, Long ownerId);

    // the exams still ahead of `after` that cover a lecture, nearest first
    @Query("select e from Exam e join e.lectures l where l.id = ?1 and e.date > ?2 order by e.date asc, e.id asc")
    List<Exam> findUpcomingByLectureId(Long lectureId, LocalDate after);

    // every exam that still lists this lecture, so a delete can drop it from their covers
    @Query("select e from Exam e join e.lectures l where l.id = ?1")
    List<Exam> findByLectureId(Long lectureId);

    // which lectures each of a course's exams lists, in one read; walking exam.lectures is a query an exam
    @Query("select e.id as examId, l.id as lectureId from Exam e join e.lectures l where e.course.id = ?1")
    List<ExamLecture> findLectureLinksByCourseId(Long courseId);

    interface ExamLecture {
        Long getExamId();
        Long getLectureId();
    }
}
