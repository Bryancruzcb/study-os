package com.studyos.repo;

import com.studyos.domain.Concept;
import java.util.List;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;

public interface ConceptRepo extends JpaRepository<Concept, Long> {
    // ordered for the same reason as QuestionRepo.findByConceptIdOrderByIdAsc
    List<Concept> findByCourseIdOrderByIdAsc(Long courseId);
    List<Concept> findByMaterialId(Long materialId);
    // a lecture's concepts in the order extraction found them, which is the order the slides teach them
    List<Concept> findByMaterialIdOrderByIdAsc(Long materialId);
    long countByCourseId(Long courseId);

    void deleteByMaterialId(Long materialId);

    // a course's concepts with the lecture each came from, in one query; without the fetch every
    // lecture would be a select of its own
    @Query("select c from Concept c join fetch c.material where c.course.id = ?1 order by c.id")
    List<Concept> findWithLectureByCourseId(Long courseId);
}
