package com.studyos.repo;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.tuple;

import com.studyos.domain.AppUser;
import com.studyos.domain.Attempt;
import com.studyos.domain.Concept;
import com.studyos.domain.Course;
import com.studyos.domain.Material;
import com.studyos.domain.MaterialPdf;
import com.studyos.domain.MockAnswer;
import com.studyos.domain.MockExam;
import com.studyos.domain.Question;
import com.studyos.domain.QuestionStatus;
import com.studyos.domain.QuestionType;
import com.studyos.domain.QuizProgress;
import com.studyos.domain.ReviewState;
import com.studyos.domain.Verdict;
import com.studyos.readiness.Readiness;
import com.studyos.readiness.ReadinessService;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.hibernate.SessionFactory;
import org.hibernate.stat.Statistics;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.jdbc.AutoConfigureTestDatabase;
import org.springframework.boot.test.autoconfigure.orm.jpa.DataJpaTest;
import org.springframework.boot.test.autoconfigure.orm.jpa.TestEntityManager;
import org.springframework.dao.DataIntegrityViolationException;
import com.studyos.domain.Exam;
import com.studyos.domain.MaterialStatus;

/**
 * The one suite that talks to a real Postgres. Everything else in this project is
 * hermetic on purpose, so this class is tagged `jpa` and surefire excludes it by
 * default; CI runs it in a separate job against a Postgres service container.
 *
 * <p>It exists because the final branch review found that two of the six merge blockers
 * it raised — Attempt.createdAt being non-null, and the ORDER BY on the concept and
 * question lookups — cannot be proven by a mocked repository. The ordering is what the
 * latest-attempt override guard trusts, so it is worth a database to check.
 */
@DataJpaTest
@AutoConfigureTestDatabase(replace = AutoConfigureTestDatabase.Replace.NONE)
@Tag("jpa")
class PersistenceTest {

    @Autowired CourseRepo courses;
    @Autowired MaterialRepo materials;
    @Autowired ConceptRepo concepts;
    @Autowired QuestionRepo questions;
    @Autowired AttemptRepo attempts;
    @Autowired ReviewStateRepo reviewStates;
    @Autowired ExamRepo exams;
    @Autowired QuizProgressRepo quizProgress;
    @Autowired AppUserRepo users;
    @Autowired MaterialPdfRepo pdfs;
    @Autowired MockExamRepo mockExams;
    @Autowired MockAnswerRepo mockAnswers;
    @Autowired TestEntityManager entityManager;

    private AppUser owner(String username) {
        AppUser u = new AppUser();
        u.username = username;
        u.passwordHash = "{noop}not-used-here";
        u.createdAt = Instant.now();
        return users.save(u);
    }

    private Course course(String name) {
        Course c = new Course();
        c.name = name;
        c.term = "Fall 2026";
        return courses.save(c);
    }

    private Material material(Course c, String hash) {
        Material m = new Material();
        m.course = c;
        m.filename = hash + ".pdf";
        m.fileHash = hash;
        m.pageCount = 12;
        return materials.save(m);
    }

    private Concept concept(Course c, Material m, String name) {
        Concept x = new Concept();
        x.course = c;
        x.material = m;
        x.name = name;
        x.summary = "summary of " + name;
        x.sourcePages = "3,4";
        return concepts.save(x);
    }

    private Question question(Concept c, QuestionType type, QuestionStatus status) {
        Question q = new Question();
        q.concept = c;
        q.type = type;
        q.prompt = "prompt for " + c.name;
        q.sourcePages = "3";
        q.status = status;
        if (type == QuestionType.MC) {
            q.optionsJson = "[\"a\",\"b\"]";
            q.correctIndex = 0;
        } else {
            q.modelAnswer = "the model answer";
            q.rubric = "the rubric";
        }
        return questions.save(q);
    }

    private Attempt attempt(Question q, Verdict verdict, Verdict graderVerdict, Instant at) {
        Attempt a = new Attempt();
        a.question = q;
        a.givenAnswer = "an answer";
        a.verdict = verdict;
        a.graderVerdict = graderVerdict;
        a.score = verdict == Verdict.CORRECT ? 1.0 : 0.0;
        a.createdAt = at;
        return attempts.save(a);
    }

    // --- the whole graph round-trips ------------------------------------------------

    @Test
    void theEntityGraphPersistsAndReadsBack() {
        Course c = course("CS 47");
        Material m = material(c, "hash-graph");
        Concept concept = concept(c, m, "pipelining");
        Question q = question(concept, QuestionType.SHORT_ANSWER, QuestionStatus.ACTIVE);
        Attempt a = attempt(q, Verdict.CORRECT, Verdict.CORRECT, Instant.now());
        ReviewState rs = reviewStates.save(ReviewState.initial(concept, LocalDate.of(2026, 9, 3)));

        assertThat(attempts.findById(a.id)).get().satisfies(found -> {
            assertThat(found.question.id).isEqualTo(q.id);
            assertThat(found.question.concept.id).isEqualTo(concept.id);
            assertThat(found.question.concept.course.id).isEqualTo(c.id);
            assertThat(found.question.concept.material.id).isEqualTo(m.id);
        });
        assertThat(reviewStates.findById(rs.id)).get().satisfies(found ->
                assertThat(found.concept.id).isEqualTo(concept.id));
    }

    // --- the constraints the review could not prove ----------------------------------

    @Test
    void anAttemptWithoutACreatedAtIsRejectedByTheDatabase() {
        Course c = course("CS 146");
        Material m = material(c, "hash-notnull");
        Question q = question(concept(c, m, "heaps"), QuestionType.SHORT_ANSWER, QuestionStatus.ACTIVE);

        Attempt a = new Attempt();
        a.question = q;
        a.givenAnswer = "an answer";
        a.verdict = Verdict.CORRECT;
        a.createdAt = null;

        assertThatThrownBy(() -> attempts.saveAndFlush(a))
                .isInstanceOf(DataIntegrityViolationException.class);
    }

    @Test
    void aCourseHoldsAFileOnceButAnotherCourseCanHoldItToo() {
        Course c = course("CS 151");
        material(c, "hash-duplicate");
        // two accounts can upload the same slides, each into their own course
        material(course("CS 151, another account's"), "hash-duplicate");

        Material second = new Material();
        second.course = c;
        second.filename = "other.pdf";
        second.fileHash = "hash-duplicate";

        assertThatThrownBy(() -> materials.saveAndFlush(second))
                .isInstanceOf(DataIntegrityViolationException.class);
    }

    // --- the ordering the bank and the override guard depend on ----------------------

    @Test
    void theQuestionBankKeepsItsOrderAfterAQuestionIsRetired() {
        Course c = course("CS 47");
        Material m = material(c, "hash-order-q");
        Concept concept = concept(c, m, "caches");
        Question first = question(concept, QuestionType.MC, QuestionStatus.ACTIVE);
        Question second = question(concept, QuestionType.SHORT_ANSWER, QuestionStatus.ACTIVE);
        Question third = question(concept, QuestionType.MC, QuestionStatus.ACTIVE);

        assertThat(questions.findByConceptIdOrderByIdAsc(concept.id))
                .extracting(q -> q.id)
                .containsExactly(first.id, second.id, third.id);

        second.status = QuestionStatus.RETIRED;
        questions.saveAndFlush(second);

        // retiring rewrites the row, which is exactly what moves it without an ORDER BY
        assertThat(questions.findByConceptIdOrderByIdAsc(concept.id))
                .extracting(q -> q.id)
                .containsExactly(first.id, second.id, third.id);
        assertThat(questions.findByConceptIdAndStatus(concept.id, QuestionStatus.ACTIVE))
                .extracting(q -> q.id)
                .containsExactlyInAnyOrder(first.id, third.id);
    }

    @Test
    void conceptsComeBackInAStableOrderForACourseAndAreFindableByMaterial() {
        Course c = course("CS 146");
        Material m = material(c, "hash-order-c");
        Concept a = concept(c, m, "sorting");
        Concept b = concept(c, m, "graphs");

        assertThat(concepts.findByCourseIdOrderByIdAsc(c.id))
                .extracting(x -> x.id)
                .containsExactly(a.id, b.id);
        assertThat(concepts.findByMaterialId(m.id))
                .extracting(x -> x.id)
                .containsExactlyInAnyOrder(a.id, b.id);
    }

    @Test
    void theLatestAttemptIsTheNewestByCreatedAtNotTheLastInserted() {
        Course c = course("CS 151");
        Material m = material(c, "hash-latest");
        Concept concept = concept(c, m, "delegation");
        Question q = question(concept, QuestionType.SHORT_ANSWER, QuestionStatus.ACTIVE);

        Instant now = Instant.now();
        Attempt newest = attempt(q, Verdict.CORRECT, Verdict.CORRECT, now);
        // inserted last, but older: a guard that trusted insertion order would pick this
        attempt(q, Verdict.INCORRECT, Verdict.INCORRECT, now.minus(1, ChronoUnit.HOURS));

        assertThat(attempts.findTopByQuestionIdOrderByCreatedAtDesc(q.id))
                .get().extracting(a -> a.id).isEqualTo(newest.id);
        assertThat(attempts.findTopByQuestionConceptIdOrderByCreatedAtDesc(concept.id))
                .get().extracting(a -> a.id).isEqualTo(newest.id);
    }

    // --- the remaining derived queries ----------------------------------------------

    @Test
    void attemptsAreReachableByConceptAndFilterableToGraderJudgements() {
        Course c = course("CS 47");
        c.owner = owner("grader-owner");
        courses.save(c);
        Material m = material(c, "hash-grader");
        Concept concept = concept(c, m, "assembly");
        Question mc = question(concept, QuestionType.MC, QuestionStatus.ACTIVE);
        Question sa = question(concept, QuestionType.SHORT_ANSWER, QuestionStatus.ACTIVE);

        Instant now = Instant.now();
        Attempt machineGraded = attempt(sa, Verdict.CORRECT, Verdict.CORRECT, now);
        Attempt graderFailed = attempt(sa, Verdict.PENDING, Verdict.PENDING, now.minus(2, ChronoUnit.MINUTES));
        Attempt multipleChoice = attempt(mc, Verdict.CORRECT, null, now.minus(5, ChronoUnit.MINUTES));

        assertThat(attempts.findByQuestionConceptId(concept.id))
                .extracting(a -> a.id)
                .containsExactlyInAnyOrder(machineGraded.id, graderFailed.id, multipleChoice.id);

        // multiple choice is never grader-judged, so it must not reach the eval denominator
        assertThat(attempts.findByQuestionConceptCourseOwnerIdAndGraderVerdictIsNotNull(c.owner.id))
                .extracting(a -> a.id)
                .containsExactlyInAnyOrder(machineGraded.id, graderFailed.id);
    }

    @Test
    void materialsAreFoundByHashAndDueConceptsComeBackOldestFirst() {
        Course c = course("CS 146");
        Material m = material(c, "hash-lookup");
        assertThat(materials.findByCourseIdAndFileHash(c.id, "hash-lookup")).get().extracting(x -> x.id).isEqualTo(m.id);
        assertThat(materials.findByCourseIdAndFileHash(c.id, "hash-that-does-not-exist")).isEmpty();
        // the same file is not found through another course
        assertThat(materials.findByCourseIdAndFileHash(course("CS 146, elsewhere").id, "hash-lookup")).isEmpty();

        Concept overdue = concept(c, m, "recursion");
        Concept dueToday = concept(c, m, "hashing");
        Concept notYetDue = concept(c, m, "tries");
        LocalDate today = LocalDate.of(2026, 9, 3);

        ReviewState a = reviewStates.save(ReviewState.initial(overdue, today.minusDays(2)));
        ReviewState b = reviewStates.save(ReviewState.initial(dueToday, today));
        reviewStates.save(ReviewState.initial(notYetDue, today.plusDays(1)));

        assertThat(reviewStates.findByConceptId(overdue.id)).get().extracting(x -> x.id).isEqualTo(a.id);

        List<ReviewState> due =
                reviewStates.findByConceptCourseIdAndDueDateLessThanEqualOrderByDueDateAsc(c.id, today);
        assertThat(due).extracting(x -> x.id).containsExactly(a.id, b.id);
    }

    // --- the lookups that keep one account out of another's rows ---------------------

    @Test
    void theOwnerScopedLookupsFindOnlyTheOwnersRows() {
        AppUser alice = owner("alice");
        AppUser bob = owner("bob");
        Course mine = course("CS 149");
        mine.owner = alice;
        courses.save(mine);
        Course fromBeforeAccounts = course("CS 47");
        Material m = material(mine, "hash-owned");
        Question q = question(concept(mine, m, "threads"), QuestionType.MC, QuestionStatus.ACTIVE);
        q.labelAnswerable = true;
        questions.save(q);
        Attempt a = attempt(q, Verdict.CORRECT, null, Instant.now());
        Exam e = exams.save(examOn(mine, "Midterm", LocalDate.of(2026, 10, 1), m));

        assertThat(courses.findByOwnerIdOrderByIdAsc(alice.id)).extracting(x -> x.id).containsExactly(mine.id);
        assertThat(courses.findByOwnerIdOrderByIdAsc(bob.id)).isEmpty();
        assertThat(courses.findByIdAndOwnerId(mine.id, alice.id)).isPresent();
        assertThat(courses.findByIdAndOwnerId(mine.id, bob.id)).isEmpty();
        assertThat(courses.findByOwnerIsNull()).extracting(x -> x.id)
                .contains(fromBeforeAccounts.id).doesNotContain(mine.id);
        assertThat(questions.findByIdAndConceptCourseOwnerId(q.id, alice.id)).isPresent();
        assertThat(questions.findByIdAndConceptCourseOwnerId(q.id, bob.id)).isEmpty();
        assertThat(questions.findByConceptCourseOwnerIdAndLabelAnswerableIsNotNull(alice.id))
                .extracting(x -> x.id).containsExactly(q.id);
        assertThat(questions.findByConceptCourseOwnerIdAndLabelAnswerableIsNotNull(bob.id)).isEmpty();
        assertThat(attempts.findByIdAndQuestionConceptCourseOwnerId(a.id, alice.id)).isPresent();
        assertThat(attempts.findByIdAndQuestionConceptCourseOwnerId(a.id, bob.id)).isEmpty();
        assertThat(exams.findByIdAndCourseOwnerId(e.id, alice.id)).isPresent();
        assertThat(exams.findByIdAndCourseOwnerId(e.id, bob.id)).isEmpty();

        QuizProgress progress = new QuizProgress();
        progress.course = mine;
        progress.orderJson = "[" + q.id + "]";
        progress.answersJson = "{}";
        progress.finished = false;
        quizProgress.save(progress);
        assertThat(quizProgress.findByCourseId(mine.id)).isPresent();
        assertThat(quizProgress.findByCourseIdAndCourseOwnerId(mine.id, alice.id)).isPresent();
        assertThat(quizProgress.findByCourseIdAndCourseOwnerId(mine.id, bob.id)).isEmpty();
    }

    @Test
    void aCourseHoldsOnlyOneQuizProgressRow() {
        Course c = course("CS 149");
        QuizProgress first = new QuizProgress();
        first.course = c;
        first.orderJson = "[1]";
        first.answersJson = "{}";
        first.finished = false;
        quizProgress.save(first);
        quizProgress.flush();

        QuizProgress second = new QuizProgress();
        second.course = c;
        second.orderJson = "[2]";
        second.answersJson = "{}";
        second.finished = true;
        assertThatThrownBy(() -> {
            quizProgress.saveAndFlush(second);
        }).isInstanceOf(DataIntegrityViolationException.class);
    }

    // --- the counts behind the course overview ---------------------------------------

    @Test
    void theOverviewCountsSeeOnlyTheirCourseOnlyActiveQuestionsAndOnlyAskableDueConcepts() {
        Course mine = course("CS 149");
        Course other = course("CS 158A");
        Material m = material(mine, "hash-overview");
        Material om = material(other, "hash-overview-other");
        Concept a = concept(mine, m, "kernel mode");
        Concept b = concept(mine, m, "process control block");
        Concept c = concept(mine, m, "context switch");
        Concept d = concept(mine, m, "system calls");
        Concept elsewhere = concept(other, om, "tcp handshake");
        question(a, QuestionType.MC, QuestionStatus.ACTIVE);
        question(a, QuestionType.SHORT_ANSWER, QuestionStatus.RETIRED);
        question(b, QuestionType.MC, QuestionStatus.ACTIVE);
        question(c, QuestionType.MC, QuestionStatus.ACTIVE);
        // its only question retired: due, but the queue has nothing to ask about it
        question(d, QuestionType.MC, QuestionStatus.RETIRED);
        question(elsewhere, QuestionType.MC, QuestionStatus.ACTIVE);
        LocalDate today = LocalDate.of(2026, 9, 4);
        reviewStates.save(ReviewState.initial(a, today.minusDays(1)));
        reviewStates.save(ReviewState.initial(b, today.plusDays(3)));
        // due today, not yesterday: the boundary the <= in the count has to include
        reviewStates.save(ReviewState.initial(c, today));
        reviewStates.save(ReviewState.initial(d, today));
        reviewStates.save(ReviewState.initial(elsewhere, today));

        // four of the five concepts, three of the five ACTIVE questions, and of this course's
        // four states the overdue one and the one due today with a question left: not the one
        // due in three days, and not the one whose only question is retired
        assertThat(concepts.countByCourseId(mine.id)).isEqualTo(4);
        assertThat(questions.countByConceptCourseIdAndStatus(mine.id, QuestionStatus.ACTIVE)).isEqualTo(3);
        assertThat(reviewStates.countDueByConceptCourseIdWithQuestionStatus(mine.id, today, QuestionStatus.ACTIVE))
            .isEqualTo(2);
    }

    // --- the quiz ---------------------------------------------------------------------

    @Test
    void theQuizReadsOneCoursesActiveQuestionsInLectureOrderWithTheirLectures() {
        Course c = course("CS 149");
        Course other = course("CS 158A");
        Material first = material(c, "hash-quiz-first");
        Material second = material(c, "hash-quiz-second");
        // the later lecture's concept is saved first, so only the ORDER BY puts the first lecture ahead
        Concept paging = concept(c, second, "paging");
        Concept processes = concept(c, first, "processes");
        Question pagingQuestion = question(paging, QuestionType.MC, QuestionStatus.ACTIVE);
        Question processQuestion = question(processes, QuestionType.SHORT_ANSWER, QuestionStatus.ACTIVE);
        question(processes, QuestionType.MC, QuestionStatus.RETIRED);
        question(concept(other, material(other, "hash-quiz-other"), "tcp"), QuestionType.MC, QuestionStatus.ACTIVE);

        List<Question> quiz = questions.findForQuiz(c.id, QuestionStatus.ACTIVE);

        assertThat(quiz).extracting(q -> q.id).containsExactly(processQuestion.id, pagingQuestion.id);
        assertThat(quiz).extracting(q -> q.concept.material.id).containsExactly(first.id, second.id);
    }

    @Test
    void explanationsFitTheirColumnsAtFullLength() {
        Course c = course("CS 149");
        Question q = question(concept(c, material(c, "hash-explained"), "paging"), QuestionType.MC, QuestionStatus.ACTIVE);
        q.explanation = "e".repeat(4000);
        q.optionExplanationsJson = "[\"" + "o".repeat(7996) + "\"]";
        q.diagram = "d".repeat(4000);

        questions.saveAndFlush(q);

        assertThat(questions.findById(q.id)).get().satisfies(found -> {
            assertThat(found.explanation).hasSize(4000);
            assertThat(found.optionExplanationsJson).hasSize(8000);
            assertThat(found.diagram).hasSize(4000);
        });
    }

    // the bytes the bank generates from and Open slide serves come back as they went in, a
    // re-upload replaces them in place, and removing a lecture's PDF really deletes the row
    @Test
    void aLecturePdfIsStoredReplacedAndDeletedByteForByte() {
        Material m = material(course("CS 152"), "hash-pdf");
        byte[] pdf = new byte[70_000];
        for (int i = 0; i < pdf.length; i++) {
            pdf[i] = (byte) (i * 31);
        }
        MaterialPdf row = new MaterialPdf();
        row.materialId = m.id;
        row.bytes = pdf;
        pdfs.saveAndFlush(row);
        entityManager.clear();

        assertThat(pdfs.findById(m.id)).get().satisfies(found -> assertThat(found.bytes).isEqualTo(pdf));

        byte[] replacement = {4, 5, 6};
        MaterialPdf kept = pdfs.findById(m.id).orElseThrow();
        kept.bytes = replacement;
        pdfs.saveAndFlush(kept);
        entityManager.clear();
        assertThat(pdfs.findById(m.id)).get().satisfies(found -> assertThat(found.bytes).isEqualTo(replacement));

        pdfs.deleteByMaterialId(m.id);
        entityManager.flush();
        entityManager.clear();
        assertThat(pdfs.findById(m.id)).isEmpty();
    }

    // the exam plan's own queries: the exams ahead of a lecture, nearest first, and the concepts it counts
    @Test
    void examPlanQueriesFindTheExamsAheadOfALectureAndTheConceptsAPlanPaces() {
        Course c = course("Operating Systems");
        Material lecture = material(c, "exam-plan-lecture");
        lecture.status = MaterialStatus.INGESTED;
        materials.save(lecture);
        material(c, "exam-plan-still-pending");
        Concept graded = concept(c, lecture, "graded");
        Concept pendingOnly = concept(c, lecture, "pending only");
        Question gradedQuestion = question(graded, QuestionType.MC, QuestionStatus.ACTIVE);
        Question pendingQuestion = question(pendingOnly, QuestionType.SHORT_ANSWER, QuestionStatus.RETIRED);
        attempts.save(examPlanAttempt(gradedQuestion, Verdict.INCORRECT));
        attempts.save(examPlanAttempt(pendingQuestion, Verdict.PENDING));
        exams.save(examOn(c, "Quiz", LocalDate.of(2026, 8, 20), lecture));
        exams.save(examOn(c, "Final", LocalDate.of(2026, 12, 10), lecture));
        exams.save(examOn(c, "Midterm", LocalDate.of(2026, 9, 26), lecture));

        assertThat(exams.findUpcomingByLectureId(lecture.id, LocalDate.of(2026, 9, 1)))
            .extracting(e -> e.name).containsExactly("Midterm", "Final");
        assertThat(exams.findByCourseIdOrderByDateAscIdAsc(c.id))
            .extracting(e -> e.name).containsExactly("Quiz", "Midterm", "Final");
        // a PENDING attempt was never graded, so its concept is not started
        assertThat(attempts.findGradedConceptIdsByCourseId(c.id, Verdict.PENDING)).containsExactly(graded.id);
        assertThat(questions.findConceptIdsByCourseIdAndStatus(c.id, QuestionStatus.ACTIVE)).containsExactly(graded.id);
        assertThat(materials.findByCourseIdAndStatusOrderByIdAsc(c.id, MaterialStatus.INGESTED))
            .extracting(m -> m.fileHash).containsExactly("exam-plan-lecture");
        assertThat(reviewStates.findByConceptCourseIdOrderByConceptIdAsc(c.id)).isEmpty();
    }

    // --- the startup job that names lectures from before titles existed -------------

    private Material lectureWith(Course c, String hash, MaterialStatus status, String title) {
        Material m = material(c, hash);
        m.status = status;
        m.title = title;
        return materials.save(m);
    }

    @Test
    void theTitleJobFindsOnlyUntitledIngestedLecturesWithTheirConceptsInOrder() {
        Course c = course("ATMS 101");
        Material older = lectureWith(c, "titles-older", MaterialStatus.INGESTED, null);
        Material named = lectureWith(c, "titles-named", MaterialStatus.INGESTED, "Albedo");
        Material pending = lectureWith(c, "titles-pending", MaterialStatus.PENDING, null);
        Material failed = lectureWith(c, "titles-failed", MaterialStatus.FAILED, null);
        Material newer = lectureWith(c, "titles-newer", MaterialStatus.INGESTED, null);
        Concept first = concept(c, older, "albedo");
        Concept second = concept(c, older, "blackbody radiation");

        // other suites may have left rows behind, so only this test's lectures are compared
        List<Long> mine = List.of(older.id, named.id, pending.id, failed.id, newer.id);
        assertThat(materials.findByStatusAndTitleIsNullOrderByIdAsc(MaterialStatus.INGESTED))
                .extracting(m -> m.id)
                .filteredOn(mine::contains)
                .containsExactly(older.id, newer.id);
        assertThat(concepts.findByMaterialIdOrderByIdAsc(older.id))
                .extracting(x -> x.id)
                .containsExactly(first.id, second.id);
    }

    @Test
    void settingAMissingTitleNeverOverwritesOne() {
        Course c = course("ATMS 101");
        Material untitled = lectureWith(c, "titles-untitled", MaterialStatus.INGESTED, null);
        Material named = lectureWith(c, "titles-already-named", MaterialStatus.INGESTED, "Albedo");

        assertThat(materials.setTitleIfMissing(untitled.id, "Albedo and blackbody radiation")).isEqualTo(1);
        // a second answer for the same lecture, a lecture extraction already named, and a deleted one
        assertThat(materials.setTitleIfMissing(untitled.id, "A second answer")).isZero();
        assertThat(materials.setTitleIfMissing(named.id, "Something else")).isZero();
        assertThat(materials.setTitleIfMissing(-1L, "Gone")).isZero();

        // the update bypasses the persistence context, so read the rows back from the database
        entityManager.clear();
        assertThat(materials.findById(untitled.id)).get()
                .extracting(m -> m.title).isEqualTo("Albedo and blackbody radiation");
        assertThat(materials.findById(named.id)).get()
                .extracting(m -> m.title).isEqualTo("Albedo");
    }

    // --- the study queue's two reads --------------------------------------------------

    /* how many SQL statements a read costs, counted from an empty persistence context as a request has */
    private long statementsFor(Runnable read) {
        entityManager.flush();
        entityManager.clear();
        long before = statementsSoFar();
        read.run();
        return statementsSoFar() - before;
    }

    private long statementsSoFar() {
        Statistics statistics = entityManager.getEntityManager().getEntityManagerFactory()
                .unwrap(SessionFactory.class).getStatistics();
        statistics.setStatisticsEnabled(true);
        return statistics.getPrepareStatementCount();
    }

    @Test
    void theQueuesCandidatesAreTheActiveQuestionsOfDueTopicsWithWhenEachWasLastAnswered() {
        Course c = course("CS 149");
        Course other = course("CS 158A");
        Material m = material(c, "hash-queue");
        LocalDate today = LocalDate.of(2026, 9, 4);
        Concept overdue = concept(c, m, "threads");
        Concept dueToday = concept(c, m, "locks");
        Concept notYetDue = concept(c, m, "paging");
        Concept nothingLeft = concept(c, m, "signals");
        Concept elsewhere = concept(other, material(other, "hash-queue-other"), "tcp");
        reviewStates.save(ReviewState.initial(overdue, today.minusDays(2)));
        reviewStates.save(ReviewState.initial(dueToday, today));
        reviewStates.save(ReviewState.initial(notYetDue, today.plusDays(1)));
        reviewStates.save(ReviewState.initial(nothingLeft, today));
        reviewStates.save(ReviewState.initial(elsewhere, today));
        Question answeredTwice = question(overdue, QuestionType.MC, QuestionStatus.ACTIVE);
        Question neverAnswered = question(overdue, QuestionType.SHORT_ANSWER, QuestionStatus.ACTIVE);
        Question retired = question(overdue, QuestionType.MC, QuestionStatus.RETIRED);
        Question pendingOnly = question(dueToday, QuestionType.SHORT_ANSWER, QuestionStatus.ACTIVE);
        question(notYetDue, QuestionType.MC, QuestionStatus.ACTIVE);
        question(nothingLeft, QuestionType.MC, QuestionStatus.RETIRED);
        question(elsewhere, QuestionType.MC, QuestionStatus.ACTIVE);
        Instant latest = Instant.parse("2026-09-03T12:00:00Z");
        attempt(answeredTwice, Verdict.CORRECT, null, latest.minus(2, ChronoUnit.HOURS));
        attempt(answeredTwice, Verdict.INCORRECT, null, latest);
        attempt(retired, Verdict.CORRECT, null, latest);
        // an answer the grader never judged was still asked, so it counts as the last time
        attempt(pendingOnly, Verdict.PENDING, Verdict.PENDING, latest.minus(1, ChronoUnit.HOURS));

        assertThat(questions.findDueCandidates(c.id, today, QuestionStatus.ACTIVE))
                .extracting(row -> row.getQuestionId(), row -> row.getConceptId(), row -> row.getLastAttemptAt())
                .containsExactlyInAnyOrder(
                        tuple(answeredTwice.id, overdue.id, latest),
                        tuple(neverAnswered.id, overdue.id, null),
                        tuple(pendingOnly.id, dueToday.id, latest.minus(1, ChronoUnit.HOURS)));
    }

    @Test
    void dueTopicsComeWithTheirLecturesInOneStatementAndConceptOrderSettlesADay() {
        Course c = course("CS 149");
        Material m = material(c, "hash-due-fetch");
        LocalDate today = LocalDate.of(2026, 9, 4);
        List<Concept> sameDay = new ArrayList<>();
        for (int i = 0; i < 12; i++) {
            sameDay.add(concept(c, m, "topic " + i));
        }
        // the newest concept's state is saved first, so only the ORDER BY can put a day in concept order
        for (int i = sameDay.size() - 1; i >= 0; i--) {
            reviewStates.save(ReviewState.initial(sameDay.get(i), today));
        }
        Concept overdue = concept(c, m, "overdue");
        reviewStates.save(ReviewState.initial(overdue, today.minusDays(1)));
        reviewStates.save(ReviewState.initial(concept(c, m, "tomorrow's"), today.plusDays(1)));

        List<ReviewState> due = new ArrayList<>();
        long statements = statementsFor(() -> due.addAll(
                reviewStates.findByConceptCourseIdAndDueDateLessThanEqualOrderByDueDateAsc(c.id, today)));

        List<Long> expected = new ArrayList<>(List.of(overdue.id));
        sameDay.forEach(concept -> expected.add(concept.id));
        assertThat(due).extracting(rs -> rs.concept.id).containsExactlyElementsOf(expected);
        assertThat(statements).as("thirteen due topics, one statement").isEqualTo(1);
        // the concept and its lecture came in that statement: reading them asks the database nothing more
        long beforeReading = statementsSoFar();
        assertThat(due).allSatisfy(rs -> {
            assertThat(rs.concept.material.fileHash).isEqualTo("hash-due-fetch");
            assertThat(rs.concept.course.name).isEqualTo("CS 149");
        });
        assertThat(statementsSoFar()).isEqualTo(beforeReading);
    }

    // --- the answer keys and the questions behind a list of ids --------------------------

    @Test
    void theReviewsReadACoursesActiveQuestionsOldestFirstWithoutAStatementForEach() {
        Course c = course("CS 149");
        Course other = course("CS 158A");
        Material first = material(c, "hash-reviews-first");
        Material second = material(c, "hash-reviews-second");
        List<Long> expected = new ArrayList<>();
        for (int i = 0; i < 15; i++) {
            // alternating lectures, so id order is neither lecture order nor concept order
            Concept concept = concept(c, i % 2 == 0 ? second : first, "topic " + i);
            expected.add(question(concept, QuestionType.MC, QuestionStatus.ACTIVE).id);
            expected.add(question(concept, QuestionType.SHORT_ANSWER, QuestionStatus.ACTIVE).id);
        }
        question(concept(c, first, "retired"), QuestionType.MC, QuestionStatus.RETIRED);
        question(concept(other, material(other, "hash-reviews-other"), "tcp"), QuestionType.MC, QuestionStatus.ACTIVE);

        List<Question> reviews = new ArrayList<>();
        long statements = statementsFor(() -> reviews.addAll(questions.findForReviews(c.id, QuestionStatus.ACTIVE)));

        assertThat(reviews).extracting(q -> q.id).containsExactlyElementsOf(expected);
        assertThat(reviews).allSatisfy(q -> assertThat(q.concept.material.id).isIn(first.id, second.id));
        // the questions with their concepts and lectures, and the one course they share
        assertThat(statements).as("thirty questions over fifteen concepts").isLessThanOrEqualTo(2);
    }

    @Test
    void questionsBehindAListOfIdsComeWithTheirLecturesWithoutAStatementForEach() {
        Course c = course("CS 149");
        Material m = material(c, "hash-by-ids");
        List<Long> wanted = new ArrayList<>();
        for (int i = 0; i < 12; i++) {
            wanted.add(question(concept(c, m, "topic " + i), QuestionType.MC, QuestionStatus.ACTIVE).id);
        }
        Question notAsked = question(concept(c, m, "left out"), QuestionType.MC, QuestionStatus.ACTIVE);
        wanted.add(-1L);

        List<Question> found = new ArrayList<>();
        long statements = statementsFor(() -> found.addAll(questions.findWithLectureByIdIn(wanted)));

        assertThat(found).extracting(q -> q.id)
                .containsExactlyInAnyOrderElementsOf(wanted.subList(0, 12))
                .doesNotContain(notAsked.id);
        assertThat(found).allSatisfy(q -> assertThat(q.concept.material.id).isEqualTo(m.id));
        assertThat(statements).isLessThanOrEqualTo(2);
    }

    // --- mock exams -------------------------------------------------------------------

    private MockExam mock(Exam exam, UUID id, Instant finishedAt) {
        MockExam mock = new MockExam();
        mock.id = id;
        mock.exam = exam;
        mock.startedAt = finishedAt.minus(30, ChronoUnit.MINUTES);
        mock.finishedAt = finishedAt;
        mock.minutes = 30;
        mock.total = 2;
        mock.correct = 1;
        mock.createdAt = finishedAt;
        return mockExams.saveAndFlush(mock);
    }

    private MockAnswer mockAnswer(MockExam mock, Question q, int position, boolean correct) {
        MockAnswer answer = new MockAnswer();
        answer.mockExam = mock;
        answer.question = q;
        answer.position = position;
        answer.picked = q.type == QuestionType.MC ? 0 : null;
        answer.answerText = q.type == QuestionType.MC ? null : "an answer";
        answer.correct = correct;
        return mockAnswers.saveAndFlush(answer);
    }

    private long mockAnswersOf(UUID mockId) {
        return entityManager.getEntityManager()
                .createQuery("select count(a) from MockAnswer a where a.mockExam.id = :id", Long.class)
                .setParameter("id", mockId).getSingleResult();
    }

    @Test
    void aMockRoundTripsUnderTheIdTheBrowserChoseWithItsAnswers() {
        Course c = course("CS 149");
        Material m = material(c, "hash-mock-roundtrip");
        Question q = question(concept(c, m, "threads"), QuestionType.SHORT_ANSWER, QuestionStatus.ACTIVE);
        Exam e = exams.save(examOn(c, "Midterm", LocalDate.of(2026, 10, 1), m));
        UUID id = UUID.randomUUID();
        Instant finished = Instant.parse("2026-09-20T18:27:40Z");
        MockAnswer answer = mockAnswer(mock(e, id, finished), q, 0, true);
        answer.answerText = "a".repeat(8000);
        mockAnswers.saveAndFlush(answer);
        entityManager.clear();

        assertThat(mockExams.findById(id)).get().satisfies(found -> {
            assertThat(found.exam.id).isEqualTo(e.id);
            assertThat(found.startedAt).isEqualTo(finished.minus(30, ChronoUnit.MINUTES));
            assertThat(found.finishedAt).isEqualTo(finished);
            assertThat(found.minutes).isEqualTo(30);
            assertThat(found.total).isEqualTo(2);
            assertThat(found.correct).isEqualTo(1);
            assertThat(found.isNew()).as("a mock read back is a saved one").isFalse();
        });
        assertThat(mockAnswers.findById(answer.id)).get().satisfies(found -> {
            assertThat(found.mockExam.id).isEqualTo(id);
            assertThat(found.question.id).isEqualTo(q.id);
            assertThat(found.position).isZero();
            assertThat(found.picked).isNull();
            assertThat(found.answerText).hasSize(8000);
            assertThat(found.correct).isTrue();
        });
    }

    @Test
    void aMockIsFoundOnlyUnderItsOwnExamAndOwnerAndAnExamsMocksComeNewestFirst() {
        AppUser alice = owner("mock-alice");
        AppUser bob = owner("mock-bob");
        Course mine = course("CS 149");
        mine.owner = alice;
        courses.save(mine);
        Material m = material(mine, "hash-mock-owned");
        Exam midterm = exams.save(examOn(mine, "Midterm", LocalDate.of(2026, 10, 1), m));
        Exam finalExam = exams.save(examOn(mine, "Final", LocalDate.of(2026, 12, 10), m));
        Instant noon = Instant.parse("2026-09-20T12:00:00Z");
        MockExam older = mock(midterm, UUID.randomUUID(), noon);
        MockExam newer = mock(midterm, UUID.randomUUID(), noon.plus(1, ChronoUnit.HOURS));
        MockExam forTheFinal = mock(finalExam, UUID.randomUUID(), noon.plus(2, ChronoUnit.HOURS));

        entityManager.flush();
        entityManager.clear();
        // one read gives the mock with the exam and the account it belongs to, which is all Owned compares
        assertThat(mockExams.findHeldById(older.id)).get().satisfies(held -> {
            assertThat(held.getMock().id).isEqualTo(older.id);
            assertThat(held.getMock().minutes).isEqualTo(older.minutes);
            assertThat(held.getExamId()).isEqualTo(midterm.id).isNotEqualTo(finalExam.id);
            assertThat(held.getOwnerId()).isEqualTo(alice.id).isNotEqualTo(bob.id);
        });
        assertThat(mockExams.findHeldById(forTheFinal.id)).get()
                .satisfies(held -> assertThat(held.getExamId()).isEqualTo(finalExam.id));
        assertThat(mockExams.findHeldById(UUID.randomUUID())).isEmpty();
        assertThat(mockExams.findByExamIdOrderByFinishedAtDescCreatedAtDescIdDesc(midterm.id))
                .extracting(found -> found.id).containsExactly(newer.id, older.id);
        assertThat(mockExams.findByExamCourseId(mine.id))
                .extracting(found -> found.id).containsExactlyInAnyOrder(older.id, newer.id, forTheFinal.id);
        assertThat(mockExams.findByExamCourseId(course("CS 158A").id)).isEmpty();
    }

    @Test
    void theSameMockIdCannotBeSavedTwice() {
        Course c = course("CS 149");
        Exam e = exams.save(examOn(c, "Midterm", LocalDate.of(2026, 10, 1)));
        Exam another = exams.save(examOn(c, "Final", LocalDate.of(2026, 12, 10)));
        UUID id = UUID.randomUUID();
        Instant finished = Instant.parse("2026-09-20T12:00:00Z");
        mock(e, id, finished);
        // a second request has a persistence context of its own, so the insert reaches the database
        entityManager.clear();

        assertThatThrownBy(() -> mock(another, id, finished))
                .isInstanceOf(DataIntegrityViolationException.class);
    }

    @Test
    void aMockHoldsAQuestionOnlyOnce() {
        Course c = course("CS 149");
        Material m = material(c, "hash-mock-once");
        Question q = question(concept(c, m, "threads"), QuestionType.MC, QuestionStatus.ACTIVE);
        MockExam mock = mock(exams.save(examOn(c, "Midterm", LocalDate.of(2026, 10, 1), m)), UUID.randomUUID(),
                Instant.parse("2026-09-20T12:00:00Z"));
        mockAnswer(mock, q, 0, true);

        assertThatThrownBy(() -> mockAnswer(mock, q, 1, false))
                .isInstanceOf(DataIntegrityViolationException.class);
    }

    // deleting an exam, and deleting a question as a lecture's removal does, with mock rows in the way
    @Test
    void anExamTakesItsMocksAndTheirAnswersWithIt() {
        Course c = course("CS 149");
        Material m = material(c, "hash-mock-exam-delete");
        Question q = question(concept(c, m, "threads"), QuestionType.MC, QuestionStatus.ACTIVE);
        Exam doomed = exams.save(examOn(c, "Midterm", LocalDate.of(2026, 10, 1), m));
        Exam kept = exams.save(examOn(c, "Final", LocalDate.of(2026, 12, 10), m));
        Instant finished = Instant.parse("2026-09-20T12:00:00Z");
        MockExam gone = mock(doomed, UUID.randomUUID(), finished);
        mockAnswer(gone, q, 0, true);
        MockExam stays = mock(kept, UUID.randomUUID(), finished);
        mockAnswer(stays, q, 0, false);
        entityManager.clear();

        exams.deleteById(doomed.id);
        entityManager.flush();
        entityManager.clear();

        assertThat(mockExams.findById(gone.id)).isEmpty();
        assertThat(mockAnswersOf(gone.id)).isZero();
        assertThat(mockExams.findById(stays.id)).isPresent();
        assertThat(mockAnswersOf(stays.id)).isEqualTo(1);
        assertThat(questions.findById(q.id)).as("the question was the lecture's, not the exam's").isPresent();
    }

    @Test
    void aQuestionTakesItsMockAnswersWithItAndLeavesTheMockWithItsScore() {
        Course c = course("CS 149");
        Material m = material(c, "hash-mock-question-delete");
        Concept concept = concept(c, m, "threads");
        Question doomed = question(concept, QuestionType.MC, QuestionStatus.ACTIVE);
        Question kept = question(concept, QuestionType.SHORT_ANSWER, QuestionStatus.ACTIVE);
        MockExam mock = mock(exams.save(examOn(c, "Midterm", LocalDate.of(2026, 10, 1), m)), UUID.randomUUID(),
                Instant.parse("2026-09-20T12:00:00Z"));
        mockAnswer(mock, doomed, 0, true);
        mockAnswer(mock, kept, 1, false);
        entityManager.clear();

        questions.deleteById(doomed.id);
        entityManager.flush();
        entityManager.clear();

        assertThat(mockAnswersOf(mock.id)).isEqualTo(1);
        assertThat(mockExams.findById(mock.id)).get().satisfies(found -> {
            assertThat(found.total).isEqualTo(2);
            assertThat(found.correct).isEqualTo(1);
        });
    }

    // --- the id a browser gives a study answer ------------------------------------------

    private Attempt attemptWithClientId(Question q, UUID clientId) {
        Attempt a = new Attempt();
        a.question = q;
        a.givenAnswer = "0";
        a.verdict = Verdict.CORRECT;
        a.score = 1.0;
        a.createdAt = Instant.now();
        a.clientId = clientId;
        return attempts.saveAndFlush(a);
    }

    @Test
    void anAnswersBrowserIdIsFoundOnlyByItsOwnerAndAnswersWithoutOneAreNotHeldToIt() {
        AppUser alice = owner("client-id-alice");
        AppUser bob = owner("client-id-bob");
        Course mine = course("CS 149");
        mine.owner = alice;
        courses.save(mine);
        Question q = question(concept(mine, material(mine, "hash-client-id"), "threads"),
                QuestionType.MC, QuestionStatus.ACTIVE);
        UUID clientId = UUID.randomUUID();
        Attempt saved = attemptWithClientId(q, clientId);
        // the unique index leaves answers with no id alone, however many there are
        attemptWithClientId(q, null);
        attemptWithClientId(q, null);
        entityManager.clear();

        // one read gives the answer with the account it belongs to, which is all Owned compares
        assertThat(attempts.findHeldByClientId(clientId)).get().satisfies(held -> {
            assertThat(held.getAttempt().id).isEqualTo(saved.id);
            assertThat(held.getAttempt().clientId).isEqualTo(clientId);
            assertThat(held.getAttempt().question.id).isEqualTo(q.id);
            assertThat(held.getOwnerId()).isEqualTo(alice.id).isNotEqualTo(bob.id);
        });
        assertThat(attempts.findHeldByClientId(UUID.randomUUID())).isEmpty();
    }

    @Test
    void anAnswerInACourseNobodyOwnsIsHeldByNobody() {
        // a course from before accounts existed has no owner until the first account adopts it
        Course unowned = course("CS 146");
        Question q = question(concept(unowned, material(unowned, "hash-client-id-unowned"), "heaps"),
                QuestionType.MC, QuestionStatus.ACTIVE);
        UUID clientId = UUID.randomUUID();
        Attempt saved = attemptWithClientId(q, clientId);
        entityManager.clear();

        assertThat(attempts.findHeldByClientId(clientId)).get().satisfies(held -> {
            assertThat(held.getAttempt().id).isEqualTo(saved.id);
            assertThat(held.getOwnerId()).isNull();
        });
    }

    @Test
    void twoAnswersCannotShareABrowsersIdEvenAcrossAccounts() {
        Course mine = course("CS 149");
        Course theirs = course("CS 158A");
        Question q = question(concept(mine, material(mine, "hash-client-id-mine"), "threads"),
                QuestionType.MC, QuestionStatus.ACTIVE);
        Question other = question(concept(theirs, material(theirs, "hash-client-id-theirs"), "tcp"),
                QuestionType.MC, QuestionStatus.ACTIVE);
        UUID clientId = UUID.randomUUID();
        attemptWithClientId(q, clientId);

        assertThatThrownBy(() -> attemptWithClientId(other, clientId))
                .isInstanceOf(DataIntegrityViolationException.class);
    }

    // --- what the readiness figure reads -----------------------------------------------

    @Test
    void readinessReadsEveryAnswerAndMockAnswerOfACourseAndNothingOfAnother() {
        Course c = course("CS 149");
        Course other = course("CS 158A");
        Material first = material(c, "hash-readiness-first");
        Material second = material(c, "hash-readiness-second");
        Material otherLecture = material(other, "hash-readiness-other");
        Concept threads = concept(c, first, "threads");
        Concept paging = concept(c, second, "paging");
        Concept tcp = concept(other, otherLecture, "tcp");
        Question threadsQuestion = question(threads, QuestionType.MC, QuestionStatus.ACTIVE);
        Question pagingQuestion = question(paging, QuestionType.SHORT_ANSWER, QuestionStatus.RETIRED);
        Question tcpQuestion = question(tcp, QuestionType.MC, QuestionStatus.ACTIVE);
        Exam midterm = exams.save(examOn(c, "Midterm", LocalDate.of(2026, 10, 1), first));
        Exam finalExam = exams.save(examOn(c, "Final", LocalDate.of(2026, 12, 10), first, second));
        Exam noLectures = exams.save(examOn(c, "Quiz", LocalDate.of(2026, 9, 10)));
        Exam otherExam = exams.save(examOn(other, "Midterm", LocalDate.of(2026, 10, 1), otherLecture));
        Instant noon = Instant.parse("2026-09-01T12:00:00Z");
        Attempt right = attempt(threadsQuestion, Verdict.CORRECT, null, noon);
        Attempt pending = attempt(pagingQuestion, Verdict.PENDING, Verdict.PENDING, noon.plusSeconds(60));
        attempt(tcpQuestion, Verdict.INCORRECT, null, noon);
        MockExam forTheFinal = mock(finalExam, UUID.randomUUID(), noon.plusSeconds(3600));
        mockAnswer(forTheFinal, pagingQuestion, 0, false);
        mockAnswer(forTheFinal, threadsQuestion, 1, true);
        MockExam elsewhere = mock(otherExam, UUID.randomUUID(), noon.plusSeconds(3600));
        mockAnswer(elsewhere, tcpQuestion, 0, true);
        entityManager.clear();

        assertThat(exams.findLectureLinksByCourseId(c.id))
                .extracting(link -> link.getExamId(), link -> link.getLectureId())
                .containsExactlyInAnyOrder(tuple(midterm.id, first.id), tuple(finalExam.id, first.id),
                        tuple(finalExam.id, second.id))
                .doesNotContain(tuple(noLectures.id, first.id));
        assertThat(concepts.findWithLectureByCourseId(c.id))
                .extracting(concept -> concept.id, concept -> concept.material.id)
                .containsExactly(tuple(threads.id, first.id), tuple(paging.id, second.id));
        // every verdict comes back: the calculation is what leaves a PENDING answer out
        assertThat(attempts.findTopicAttemptsByCourseId(c.id))
                .extracting(a -> a.getConceptId(), a -> a.getAttemptId(), a -> a.getCreatedAt(), a -> a.getVerdict())
                .containsExactlyInAnyOrder(
                        tuple(threads.id, right.id, noon, Verdict.CORRECT),
                        tuple(paging.id, pending.id, noon.plusSeconds(60), Verdict.PENDING));
        assertThat(mockAnswers.findTopicAnswersByCourseId(c.id))
                .extracting(a -> a.getConceptId(), a -> a.getMockId(), a -> a.getFinishedAt(), a -> a.getPosition(),
                        a -> a.getCorrect())
                .containsExactlyInAnyOrder(
                        tuple(paging.id, forTheFinal.id, noon.plusSeconds(3600), 0, false),
                        tuple(threads.id, forTheFinal.id, noon.plusSeconds(3600), 1, true));
    }

    @Test
    void theReadinessFigureCostsTheSameStatementsForFortyTopicsAsForFour() {
        Course c = course("CS 149");
        Material m = material(c, "hash-readiness-bounded");
        Exam midterm = exams.save(examOn(c, "Midterm", LocalDate.of(2026, 10, 1), m));
        MockExam mock = mock(midterm, UUID.randomUUID(), Instant.parse("2026-09-01T10:00:00Z"));
        ReadinessService service = new ReadinessService(exams, concepts, questions, attempts, mockExams, mockAnswers,
                Clock.fixed(Instant.parse("2026-09-01T12:00:00Z"), ZoneOffset.UTC));
        Instant studied = Instant.parse("2026-09-01T09:00:00Z");
        int[] position = {0};
        // each topic: right in study, then right in the mock an hour later, so every one is secure
        Runnable fourMoreTopics = () -> {
            for (int i = 0; i < 4; i++) {
                Question q = question(concept(c, m, "topic"), QuestionType.MC, QuestionStatus.ACTIVE);
                attempt(q, Verdict.CORRECT, null, studied);
                mockAnswer(mock, q, position[0]++, true);
            }
        };

        fourMoreTopics.run();
        List<Readiness.ExamReadiness> few = new ArrayList<>();
        long statementsForFour = statementsFor(() -> few.addAll(service.forCourse(c.id)));
        for (int i = 0; i < 9; i++) {
            fourMoreTopics.run();
        }
        List<Readiness.ExamReadiness> many = new ArrayList<>();
        long statementsForForty = statementsFor(() -> many.addAll(service.forCourse(c.id)));

        assertThat(few).singleElement().satisfies(r -> assertThat(r.topics()).isEqualTo(4));
        assertThat(many).singleElement().satisfies(r -> {
            assertThat(r.examId()).isEqualTo(midterm.id);
            assertThat(r.topics()).isEqualTo(40);
            assertThat(r.secure()).isEqualTo(40);
            assertThat(r.percent()).isEqualTo(100);
            assertThat(r.mocks()).isEqualTo(1);
            assertThat(r.lastMock().id()).isEqualTo(mock.id);
        });
        assertThat(statementsForForty).isEqualTo(statementsForFour);
        assertThat(statementsForForty).as("a handful of reads, none of them per topic").isLessThanOrEqualTo(8);
    }

    private static Attempt examPlanAttempt(Question q, Verdict verdict) {
        Attempt a = new Attempt();
        a.question = q;
        a.verdict = verdict;
        a.createdAt = Instant.parse("2026-09-01T12:00:00Z");
        return a;
    }

    private static Exam examOn(Course c, String name, LocalDate date, Material... lectures) {
        Exam e = new Exam();
        e.course = c;
        e.name = name;
        e.date = date;
        e.lectures.addAll(List.of(lectures));
        return e;
    }
}
