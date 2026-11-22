package com.studyos.auth;

import static org.hamcrest.Matchers.contains;
import static org.hamcrest.Matchers.hasSize;
import static org.hamcrest.Matchers.nullValue;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.springframework.http.MediaType.APPLICATION_JSON;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.authentication;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.csrf;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.studyos.ai.AiClient;
import com.studyos.domain.*;
import com.studyos.repo.*;
import com.studyos.study.StudyService;
import jakarta.persistence.EntityManager;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.hibernate.SessionFactory;
import org.hibernate.stat.Statistics;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.mock.mockito.MockBean;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.test.web.servlet.request.RequestPostProcessor;
import org.springframework.transaction.annotation.Transactional;

/**
 * Two accounts against a real database, with the real ownership checks. Every endpoint that takes an
 * id is tried with the other account's ids and has to answer 404 without changing anything, and the
 * lists and the eval report have to leave the other account's rows out. The controller tests mock
 * Owned, so this is where the queries behind it meet the endpoints.
 *
 * <p>The startup title job is off here: it would read and write lectures on another thread while
 * the tests run.
 */
@SpringBootTest(properties = "app.titles.backfill-on-start=false")
@AutoConfigureMockMvc
@Transactional
@Tag("jpa")
class AccountsIsolationTest {
    @Autowired MockMvc mvc;
    @Autowired AuthService authService;
    @Autowired CourseRepo courses;
    @Autowired MaterialRepo materials;
    @Autowired ConceptRepo concepts;
    @Autowired QuestionRepo questions;
    @Autowired ReviewStateRepo reviewStates;
    @Autowired AttemptRepo attempts;
    @Autowired ExamRepo exams;
    @Autowired MockExamRepo mockExams;
    @Autowired EntityManager entityManager;
    @Autowired JdbcTemplate jdbc;
    @Autowired ObjectMapper json;
    @Autowired StudyService studyService;
    // nothing here may reach the provider, and a mock proves it
    @MockBean AiClient ai;

    AppUser alice;
    AppUser bob;
    Course aliceCourse;
    Course bobCourse;
    Question aliceQuestion;
    Attempt aliceAttempt;
    Exam aliceExam;
    Material aliceLecture;

    @BeforeEach
    void twoAccountsAndOneCourseFullOfAlicesWork() {
        alice = authService.signup("alice", "alice-password", null);
        bob = authService.signup("bob", "bob-password", null);
        aliceCourse = course(alice, "CS 149");
        bobCourse = course(bob, "CS 158A");

        aliceLecture = new Material();
        aliceLecture.course = aliceCourse;
        aliceLecture.filename = "Lecture 1.pdf";
        aliceLecture.fileHash = "isolation-lecture";
        aliceLecture.status = MaterialStatus.INGESTED;
        materials.save(aliceLecture);
        Concept concept = new Concept();
        concept.course = aliceCourse;
        concept.material = aliceLecture;
        concept.name = "threads";
        concepts.save(concept);
        aliceQuestion = new Question();
        aliceQuestion.concept = concept;
        aliceQuestion.type = QuestionType.MC;
        aliceQuestion.prompt = "What does a thread share with the other threads of its process?";
        aliceQuestion.optionsJson = "[\"the address space\",\"the stack\"]";
        aliceQuestion.correctIndex = 0;
        // labeled and failing a check, so it is listed in alice's report and must not be in bob's
        aliceQuestion.labelAnswerable = true;
        aliceQuestion.labelCorrectAnswer = false;
        aliceQuestion.labelUnambiguous = true;
        questions.save(aliceQuestion);
        reviewStates.save(ReviewState.initial(concept, LocalDate.now()));
        aliceAttempt = new Attempt();
        aliceAttempt.question = aliceQuestion;
        aliceAttempt.verdict = Verdict.INCORRECT;
        aliceAttempt.score = 0.0;
        aliceAttempt.createdAt = Instant.now();
        attempts.save(aliceAttempt);
        aliceExam = new Exam();
        aliceExam.course = aliceCourse;
        aliceExam.name = "Midterm";
        aliceExam.date = LocalDate.now().plusDays(30);
        aliceExam.lectures.add(aliceLecture);
        exams.save(aliceExam);
    }

    @Test
    void everyEndpointAnswers404ToAnotherAccountsIdsAndChangesNothing() throws Exception {
        long c = aliceCourse.id;
        long q = aliceQuestion.id;
        long a = aliceAttempt.id;
        long e = aliceExam.id;
        long m = aliceLecture.id;
        String exam = "{\"name\":\"Final\",\"date\":\"2026-12-10\",\"lectureIds\":[]}";
        List<MockHttpServletRequestBuilder> probes = List.of(
            get("/api/courses/{id}/bank", c),
            multipart("/api/courses/{id}/materials", c).file(new MockMultipartFile(
                "file", "deck.pdf", "application/pdf", "%PDF-1.7".getBytes(StandardCharsets.UTF_8))),
            post("/api/questions/{id}/retire", q),
            post("/api/questions/{id}/restore", q),
            post("/api/questions/{id}/label", q).contentType(APPLICATION_JSON)
                .content("{\"answerable\":false,\"correctAnswer\":false,\"unambiguous\":false}"),
            get("/api/dashboard").param("courseId", String.valueOf(c)),
            get("/api/courses/{id}/lectures", c),
            get("/api/courses/{id}/exams", c),
            post("/api/courses/{id}/exams", c).contentType(APPLICATION_JSON).content(exam),
            put("/api/exams/{id}", e).contentType(APPLICATION_JSON).content(exam),
            delete("/api/exams/{id}", e),
            delete("/api/materials/{id}", m),
            get("/api/study/next").param("courseId", String.valueOf(c)),
            get("/api/study/queue").param("courseId", String.valueOf(c)),
            get("/api/courses/{id}/readiness", c),
            get("/api/courses/{id}/reviews", c),
            put("/api/exams/{id}/mocks/{mockId}", e, UUID.randomUUID()).contentType(APPLICATION_JSON)
                .content(mockOf(q, 0)),
            get("/api/exams/{id}/mocks", e),
            get("/api/courses/{id}/quiz", c),
            get("/api/courses/{id}/quiz/progress", c),
            put("/api/courses/{id}/quiz/progress", c).contentType(APPLICATION_JSON)
                .content("{\"order\":[1],\"answers\":{},\"finished\":false}"),
            delete("/api/courses/{id}/quiz/progress", c),
            put("/api/courses/{id}/archived", c).contentType(APPLICATION_JSON).content("{\"archived\":true}"),
            delete("/api/courses/{id}", c),
            get("/api/questions/{id}/review", q),
            post("/api/study/answer").contentType(APPLICATION_JSON).content("{\"questionId\":" + q + ",\"answerIndex\":0}"),
            post("/api/study/attempts/{id}/override", a),
            post("/api/study/attempts/{id}/self-grade", a).contentType(APPLICATION_JSON).content("{\"correct\":true}"));

        for (MockHttpServletRequestBuilder probe : probes) {
            mvc.perform(probe.with(as(bob)).with(csrf()))
                .andExpect(result -> assertEquals(404, result.getResponse().getStatus(),
                    () -> result.getRequest().getMethod() + " " + result.getRequest().getRequestURI()));
        }

        Question untouched = questions.findById(q).orElseThrow();
        assertEquals(QuestionStatus.ACTIVE, untouched.status);
        assertEquals(Boolean.TRUE, untouched.labelAnswerable);
        assertEquals("Midterm", exams.findById(e).orElseThrow().name);
        assertTrue(materials.findByCourseIdAndFileHash(c, "isolation-lecture").isPresent());
        assertEquals(1, attempts.findByQuestionConceptId(aliceQuestion.concept.id).size());
        assertFalse(courses.findById(c).orElseThrow().archived);
        assertTrue(mockExams.findByExamCourseId(c).isEmpty());
        verifyNoInteractions(ai);
    }

    @Test
    void theOwnerArchivesRestoresAndDeletesACourseWithEverythingInIt() throws Exception {
        long c = aliceCourse.id;
        mvc.perform(put("/api/courses/{id}/quiz/progress", c).with(as(alice)).with(csrf())
                .contentType(APPLICATION_JSON)
                .content("{\"order\":[" + aliceQuestion.id + "],\"answers\":{},\"finished\":false}"))
            .andExpect(status().isOk());

        mvc.perform(put("/api/courses/{id}/archived", c).with(as(alice)).with(csrf())
                .contentType(APPLICATION_JSON).content("{\"archived\":true}"))
            .andExpect(status().isNoContent());
        mvc.perform(get("/api/courses/overview").with(as(alice)))
            .andExpect(jsonPath("$[0].archived").value(true));
        mvc.perform(put("/api/courses/{id}/archived", c).with(as(alice)).with(csrf())
                .contentType(APPLICATION_JSON).content("{\"archived\":false}"))
            .andExpect(status().isNoContent());
        mvc.perform(get("/api/courses/overview").with(as(alice)))
            .andExpect(jsonPath("$[0].archived").value(false));

        long concept = aliceQuestion.concept.id;
        mvc.perform(delete("/api/courses/{id}", c).with(as(alice)).with(csrf()))
            .andExpect(status().isNoContent());
        // flushed, so a foreign key the delete missed fails here rather than at a commit the test never makes
        courses.flush();
        assertTrue(courses.findById(c).isEmpty());
        assertTrue(materials.findById(aliceLecture.id).isEmpty());
        assertTrue(concepts.findById(concept).isEmpty());
        assertTrue(questions.findById(aliceQuestion.id).isEmpty());
        assertTrue(attempts.findById(aliceAttempt.id).isEmpty());
        assertTrue(exams.findById(aliceExam.id).isEmpty());
        assertTrue(courses.findById(bobCourse.id).isPresent());
        mvc.perform(get("/api/courses/overview").with(as(alice)))
            .andExpect(jsonPath("$.length()").value(0));
    }

    @Test
    void theListsAndTheReportLeaveTheOtherAccountOut() throws Exception {
        mvc.perform(get("/api/courses/overview").with(as(bob)))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$[*].id", contains(bobCourse.id.intValue())));
        mvc.perform(get("/api/courses").with(as(bob)))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$[*].id", contains(bobCourse.id.intValue())));
        mvc.perform(get("/api/eval/report").with(as(bob)))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.labeled").value(0))
            .andExpect(jsonPath("$.needsReview", hasSize(0)));

        mvc.perform(get("/api/eval/report").with(as(alice)))
            .andExpect(jsonPath("$.labeled").value(1))
            .andExpect(jsonPath("$.needsReview[0].questionId").value(aliceQuestion.id.intValue()));
    }

    @Test
    void theOwnerStillReachesEverything() throws Exception {
        mvc.perform(get("/api/courses/{id}/bank", aliceCourse.id).with(as(alice)))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$[0].questions[0].id").value(aliceQuestion.id.intValue()));
        mvc.perform(get("/api/dashboard").param("courseId", String.valueOf(aliceCourse.id)).with(as(alice)))
            .andExpect(status().isOk());
        mvc.perform(get("/api/courses/{id}/exams", aliceCourse.id).with(as(alice)))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$[0].id").value(aliceExam.id.intValue()));
        mvc.perform(get("/api/study/next").param("courseId", String.valueOf(aliceCourse.id)).with(as(alice)))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.id").value(aliceQuestion.id.intValue()));
        mvc.perform(get("/api/courses/{id}/quiz", aliceCourse.id).with(as(alice)))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$[0].id").value(aliceQuestion.id.intValue()));
        mvc.perform(get("/api/courses/{id}/quiz/progress", aliceCourse.id).with(as(alice)))
            .andExpect(status().isNoContent());
        mvc.perform(put("/api/courses/{id}/quiz/progress", aliceCourse.id).with(as(alice)).with(csrf())
                .contentType(APPLICATION_JSON)
                .content("{\"order\":[" + aliceQuestion.id + "],\"answers\":{},\"finished\":false}"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.order[0]").value(aliceQuestion.id.intValue()));
        mvc.perform(get("/api/courses/{id}/quiz/progress", aliceCourse.id).with(as(alice)))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.order[0]").value(aliceQuestion.id.intValue()));
        mvc.perform(get("/api/questions/{id}/review", aliceQuestion.id).with(as(alice)))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.id").value(aliceQuestion.id.intValue()));
    }

    // ---- readiness, the answer keys and today's queue -----------------------------------------------

    @Test
    void theOwnerReadsReadinessTheReviewsAndTheQueue() throws Exception {
        long c = aliceCourse.id;
        mvc.perform(get("/api/courses/{id}/readiness", c).with(as(alice)))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.length()").value(1))
            .andExpect(jsonPath("$[0].examId").value(aliceExam.id.intValue()))
            .andExpect(jsonPath("$[0].topics").value(1))
            // the one answer on record is wrong
            .andExpect(jsonPath("$[0].weak").value(1))
            .andExpect(jsonPath("$[0].percent").value(0))
            .andExpect(jsonPath("$[0].weakest[0].conceptId").value(aliceQuestion.concept.id.intValue()))
            .andExpect(jsonPath("$[0].weakest[0].name").value("threads"))
            .andExpect(jsonPath("$[0].weakest[0].lectureId").value(aliceLecture.id.intValue()))
            .andExpect(jsonPath("$[0].weakest[0].lecture").value("Lecture 1.pdf"))
            .andExpect(jsonPath("$[0].weakest[0].standing").value("WEAK"))
            .andExpect(jsonPath("$[0].weakest[0].attempts").value(1))
            .andExpect(jsonPath("$[0].weakest[0].correct").value(0))
            .andExpect(jsonPath("$[0].mocks").value(0))
            .andExpect(jsonPath("$[0].lastMock").value(nullValue()));
        mvc.perform(get("/api/courses/{id}/reviews", c).with(as(alice)))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.length()").value(1))
            .andExpect(jsonPath("$[0].id").value(aliceQuestion.id.intValue()))
            .andExpect(jsonPath("$[0].correctIndex").value(0));
        mvc.perform(get("/api/study/queue").param("courseId", String.valueOf(c)).with(as(alice)))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.day").value(LocalDate.now().toString()))
            .andExpect(jsonPath("$.questions.length()").value(1))
            .andExpect(jsonPath("$.questions[0].id").value(aliceQuestion.id.intValue()))
            .andExpect(jsonPath("$.questions[0].correctIndex").doesNotExist());
        // the head of the queue is the question next asks
        mvc.perform(get("/api/study/next").param("courseId", String.valueOf(c)).with(as(alice)))
            .andExpect(jsonPath("$.id").value(aliceQuestion.id.intValue()));
        // bob's own course has no exam and nothing due
        mvc.perform(get("/api/courses/{id}/readiness", bobCourse.id).with(as(bob)))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.length()").value(0));
        mvc.perform(get("/api/courses/{id}/reviews", bobCourse.id).with(as(bob)))
            .andExpect(jsonPath("$.length()").value(0));
        mvc.perform(get("/api/study/queue").param("courseId", String.valueOf(bobCourse.id)).with(as(bob)))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.questions.length()").value(0));
    }

    @Test
    void theQueueAndNextCostTheSameStatementsForTwentyOneDueTopicsAsForOne() {
        long c = aliceCourse.id;
        // the day's plan is made on the first read of the day and not again, so it is made before counting
        studyService.queue(c);
        long queueForOne = statementsFor(() -> studyService.queue(c));
        long nextForOne = statementsFor(() -> studyService.next(c));
        for (int i = 0; i < 20; i++) {
            Concept concept = new Concept();
            concept.course = aliceCourse;
            concept.material = aliceLecture;
            concept.name = "topic " + i;
            concepts.save(concept);
            for (int n = 0; n < 2; n++) {
                Question question = new Question();
                question.concept = concept;
                question.type = QuestionType.MC;
                question.prompt = "question " + n + " of topic " + i;
                question.optionsJson = "[\"a\",\"b\"]";
                question.correctIndex = 0;
                questions.save(question);
            }
            reviewStates.save(ReviewState.initial(concept, LocalDate.now()));
        }

        List<Question> queued = new ArrayList<>();
        long queueForMany = statementsFor(() -> queued.addAll(studyService.queue(c).questions()));
        List<Question> asked = new ArrayList<>();
        long nextForMany = statementsFor(() -> asked.add(studyService.next(c).orElseThrow()));

        assertEquals(21, queued.size());
        assertEquals(21, queued.stream().map(question -> question.concept.id).distinct().count(), "one question a topic");
        assertEquals(queued.get(0).id, asked.get(0).id, "next asks the head of the queue");
        assertEquals(queueForOne, queueForMany);
        assertEquals(nextForOne, nextForMany);
    }

    /* how many SQL statements a read costs, counted from an empty persistence context as a request has */
    private long statementsFor(Runnable read) {
        endOfRequest();
        Statistics statistics = entityManager.getEntityManagerFactory().unwrap(SessionFactory.class).getStatistics();
        statistics.setStatisticsEnabled(true);
        long before = statistics.getPrepareStatementCount();
        read.run();
        return statistics.getPrepareStatementCount() - before;
    }

    // ---- mock exams -----------------------------------------------------------------------------------

    @Test
    void aMockIsSavedOnceFeedsReadinessAndRecordsNoStudyAttempt() throws Exception {
        UUID mockId = UUID.randomUUID();
        long concept = aliceQuestion.concept.id;

        saveMock(alice, aliceExam, mockId, mockOf(aliceQuestion.id, 0))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.id").value(mockId.toString()))
            .andExpect(jsonPath("$.examId").value(aliceExam.id.intValue()))
            .andExpect(jsonPath("$.startedAt").value("2026-01-01T10:00:00Z"))
            .andExpect(jsonPath("$.minutes").value(30))
            .andExpect(jsonPath("$.total").value(1))
            .andExpect(jsonPath("$.correct").value(1))
            .andExpect(jsonPath("$.percent").value(100));
        endOfRequest();
        // the browser said 2099; nothing is stored as finished later than it arrived
        MockExam saved = mockExams.findById(mockId).orElseThrow();
        assertFalse(saved.finishedAt.isAfter(Instant.now()));

        // sent again, and even with another answer: the first save stands and no row is added
        saveMock(alice, aliceExam, mockId, mockOf(aliceQuestion.id, 1))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.id").value(mockId.toString()))
            .andExpect(jsonPath("$.correct").value(1))
            .andExpect(jsonPath("$.finishedAt").value(saved.finishedAt.toString()));
        endOfRequest();
        assertEquals(1, count("mock_exam where exam_id = ?", aliceExam.id));
        assertEquals(1, count("mock_answer where mock_exam_id = ?", mockId));

        mvc.perform(get("/api/exams/{id}/mocks", aliceExam.id).with(as(alice)))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.length()").value(1))
            .andExpect(jsonPath("$[0].id").value(mockId.toString()));
        // wrong in study, right in the mock after it: one right at the end of the run
        mvc.perform(get("/api/courses/{id}/readiness", aliceCourse.id).with(as(alice)))
            .andExpect(jsonPath("$[0].shaky").value(1))
            .andExpect(jsonPath("$[0].percent").value(50))
            .andExpect(jsonPath("$[0].weakest[0].attempts").value(2))
            .andExpect(jsonPath("$[0].weakest[0].correct").value(1))
            .andExpect(jsonPath("$[0].mocks").value(1))
            .andExpect(jsonPath("$[0].lastMock.id").value(mockId.toString()))
            .andExpect(jsonPath("$[0].lastMock.correct").value(1))
            .andExpect(jsonPath("$[0].lastMock.total").value(1))
            .andExpect(jsonPath("$[0].lastMock.percent").value(100));

        // a mock is no study attempt and moves no review date
        assertEquals(1, attempts.findByQuestionConceptId(concept).size());
        ReviewState schedule = reviewStates.findByConceptId(concept).orElseThrow();
        assertEquals(0, schedule.streak);
        assertEquals(1, schedule.intervalDays);
        assertEquals(LocalDate.now(), schedule.dueDate);
        verifyNoInteractions(ai);
    }

    @Test
    void aMockThatBreaksARuleIsTurnedDownWithItsSentenceAndSavesNothing() throws Exception {
        Question bobQuestion = questionIn(bobCourse, "bob-lecture");
        UUID mockId = UUID.randomUUID();

        // a question of another account's course is turned down like one that does not exist
        saveMock(alice, aliceExam, mockId, mockOf(bobQuestion.id, 0))
            .andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.error").value("Every question in a mock exam comes from the exam's course."));
        saveMock(alice, aliceExam, mockId, mockOf(-1, 0))
            .andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.error").value("Every question in a mock exam comes from the exam's course."));
        saveMock(alice, aliceExam, mockId, "{\"startedAt\":\"2026-01-01T10:00:00Z\","
                + "\"finishedAt\":\"2026-01-01T09:00:00Z\",\"minutes\":30,\"answers\":[{\"questionId\":"
                + aliceQuestion.id + ",\"picked\":0}]}")
            .andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.error").value("A mock exam cannot finish before it starts."));
        saveMock(alice, aliceExam, mockId, "{}")
            .andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.error").value("A mock exam needs the time it started and the time it finished."));

        endOfRequest();
        assertEquals(0, count("mock_exam where id = ?", mockId));
    }

    @Test
    void anIdAnotherAccountAlreadyUsedIsA404AndNothingOfTheirsComesBack() throws Exception {
        UUID clientId = UUID.randomUUID();
        UUID mockId = UUID.randomUUID();
        answer(alice, "{\"questionId\":" + aliceQuestion.id + ",\"answerIndex\":0,\"clientId\":\"" + clientId + "\"}")
            .andExpect(status().isOk());
        saveMock(alice, aliceExam, mockId, mockOf(aliceQuestion.id, 0)).andExpect(status().isOk());
        endOfRequest();
        Question bobQuestion = questionIn(bobCourse, "bob-lecture");
        Exam bobExam = examOn(bobCourse, "Bob's midterm");
        Exam aliceFinal = examOn(aliceCourse, "Final");

        // bob's own question, under the id alice's answer holds
        answer(bob, "{\"questionId\":" + bobQuestion.id + ",\"answerIndex\":0,\"clientId\":\"" + clientId + "\"}")
            .andExpect(status().isNotFound())
            .andExpect(jsonPath("$.id").doesNotExist())
            .andExpect(jsonPath("$.verdict").doesNotExist())
            .andExpect(jsonPath("$.answerKey").doesNotExist());
        // bob's own exam, under the id alice's mock holds
        saveMock(bob, bobExam, mockId, mockOf(bobQuestion.id, 0))
            .andExpect(status().isNotFound())
            .andExpect(jsonPath("$.id").doesNotExist());
        // and alice's own other exam: a mock belongs to the exam it was saved for
        saveMock(alice, aliceFinal, mockId, mockOf(aliceQuestion.id, 0)).andExpect(status().isNotFound());

        endOfRequest();
        assertTrue(attempts.findByQuestionConceptId(bobQuestion.concept.id).isEmpty());
        assertEquals(0, count("mock_exam where exam_id in (?, ?)", bobExam.id, aliceFinal.id));
        assertEquals(1, count("mock_exam where id = ? and exam_id = ?", mockId, aliceExam.id));
        assertEquals(1, count("attempt where client_id = ?", clientId));
        mvc.perform(get("/api/exams/{id}/mocks", bobExam.id).with(as(bob)))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.length()").value(0));
    }

    // ---- an answer with the browser's id, and one the student marked ----------------------------------

    @Test
    void anAnswerSentTwiceUnderOneIdIsStoredOnceAndSchedulesOnce() throws Exception {
        UUID clientId = UUID.randomUUID();
        long concept = aliceQuestion.concept.id;
        String body = "{\"questionId\":" + aliceQuestion.id + ",\"answerIndex\":0,\"clientId\":\"" + clientId + "\"}";

        long first = idOf(answer(alice, body)
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.verdict").value("CORRECT"))
            .andExpect(jsonPath("$.answerKey").value("the address space")));
        endOfRequest();
        long replay = idOf(answer(alice, body).andExpect(status().isOk()));
        endOfRequest();
        // the replay picks the wrong option this time: the stored result comes back, not a new marking
        long changed = idOf(answer(alice, body.replace("\"answerIndex\":0", "\"answerIndex\":1"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.verdict").value("CORRECT"))
            .andExpect(jsonPath("$.score").value(1.0)));
        endOfRequest();

        assertEquals(first, replay);
        assertEquals(first, changed);
        assertEquals(2, attempts.findByQuestionConceptId(concept).size(), "the one from before, and this answer once");
        assertEquals(clientId, attempts.findById(first).orElseThrow().clientId);
        ReviewState schedule = reviewStates.findByConceptId(concept).orElseThrow();
        assertEquals(1, schedule.streak, "one right answer, scheduled once");
        assertEquals(3, schedule.intervalDays);
    }

    @Test
    void aWrittenAnswerTheStudentMarkedIsRecordedWithNoGraderVerdictAndNoModelCall() throws Exception {
        Question written = new Question();
        written.concept = aliceQuestion.concept;
        written.type = QuestionType.SHORT_ANSWER;
        written.prompt = "What does a thread share with the other threads of its process?";
        written.modelAnswer = "The address space.";
        written.rubric = "- names the address space";
        questions.save(written);
        long concept = written.concept.id;

        long id = idOf(answer(alice, "{\"questionId\":" + written.id + ",\"answerText\":\"the address space\","
                + "\"selfCorrect\":true,\"clientId\":\"" + UUID.randomUUID() + "\"}")
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.verdict").value("CORRECT"))
            .andExpect(jsonPath("$.score").value(1.0))
            .andExpect(jsonPath("$.feedback").value(nullValue()))
            .andExpect(jsonPath("$.answerKey").value("The address space.")));
        endOfRequest();

        Attempt stored = attempts.findById(id).orElseThrow();
        assertEquals("the address space", stored.givenAnswer);
        assertEquals(Verdict.CORRECT, stored.verdict);
        assertNull(stored.graderVerdict);
        assertNull(stored.graderRaw);
        assertNull(stored.feedback);
        assertFalse(stored.overridden);
        assertEquals(1, reviewStates.findByConceptId(concept).orElseThrow().streak);
        // no grader judged it, so the grader-agreement figure has nothing new to count
        mvc.perform(get("/api/eval/report").with(as(alice)))
            .andExpect(jsonPath("$.gradedShortAnswers").value(0));
        verifyNoInteractions(ai);
    }

    // ---- the deletes, with mock rows in the way -------------------------------------------------------

    @Test
    void anExamIsDeletedWithItsMocks() throws Exception {
        UUID mockId = UUID.randomUUID();
        saveMock(alice, aliceExam, mockId, mockOf(aliceQuestion.id, 0)).andExpect(status().isOk());
        endOfRequest();

        mvc.perform(delete("/api/exams/{id}", aliceExam.id).with(as(alice)).with(csrf()))
            .andExpect(status().isNoContent());
        endOfRequest();

        assertTrue(exams.findById(aliceExam.id).isEmpty());
        assertEquals(0, count("mock_exam where id = ?", mockId));
        assertEquals(0, count("mock_answer where mock_exam_id = ?", mockId));
        assertTrue(questions.findById(aliceQuestion.id).isPresent());
        mvc.perform(get("/api/courses/{id}/readiness", aliceCourse.id).with(as(alice)))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.length()").value(0));
    }

    @Test
    void aLectureIsDeletedWithItsQuestionsMockAnswersAndTheMockKeepsItsScore() throws Exception {
        UUID mockId = UUID.randomUUID();
        saveMock(alice, aliceExam, mockId, mockOf(aliceQuestion.id, 0)).andExpect(status().isOk());
        endOfRequest();

        mvc.perform(delete("/api/materials/{id}", aliceLecture.id).with(as(alice)).with(csrf()))
            .andExpect(status().isNoContent());
        endOfRequest();

        assertTrue(materials.findById(aliceLecture.id).isEmpty());
        assertTrue(questions.findById(aliceQuestion.id).isEmpty());
        assertEquals(0, count("mock_answer where mock_exam_id = ?", mockId));
        mvc.perform(get("/api/exams/{id}/mocks", aliceExam.id).with(as(alice)))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.length()").value(1))
            .andExpect(jsonPath("$[0].id").value(mockId.toString()))
            .andExpect(jsonPath("$[0].total").value(1))
            .andExpect(jsonPath("$[0].correct").value(1));
        // the exam covers nothing now, and still counts its mock
        mvc.perform(get("/api/courses/{id}/readiness", aliceCourse.id).with(as(alice)))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$[0].topics").value(0))
            .andExpect(jsonPath("$[0].percent").value(0))
            .andExpect(jsonPath("$[0].mocks").value(1));
    }

    @Test
    void aCourseIsDeletedWithItsMocksAndAnswersUnderABrowsersId() throws Exception {
        UUID mockId = UUID.randomUUID();
        UUID clientId = UUID.randomUUID();
        saveMock(alice, aliceExam, mockId, mockOf(aliceQuestion.id, 0)).andExpect(status().isOk());
        answer(alice, "{\"questionId\":" + aliceQuestion.id + ",\"answerIndex\":0,\"clientId\":\"" + clientId + "\"}")
            .andExpect(status().isOk());
        endOfRequest();

        mvc.perform(delete("/api/courses/{id}", aliceCourse.id).with(as(alice)).with(csrf()))
            .andExpect(status().isNoContent());
        endOfRequest();

        assertTrue(courses.findById(aliceCourse.id).isEmpty());
        assertTrue(exams.findById(aliceExam.id).isEmpty());
        assertTrue(questions.findById(aliceQuestion.id).isEmpty());
        assertEquals(0, count("mock_exam where id = ?", mockId));
        assertEquals(0, count("mock_answer where mock_exam_id = ?", mockId));
        assertEquals(0, count("attempt where client_id = ?", clientId));
        assertTrue(courses.findById(bobCourse.id).isPresent());
    }

    /* a finished mock of one multiple-choice answer, as a browser whose clock runs far ahead would send it */
    private static String mockOf(long questionId, int picked) {
        return "{\"startedAt\":\"2026-01-01T10:00:00Z\",\"finishedAt\":\"2099-01-01T00:00:00Z\",\"minutes\":30,"
            + "\"answers\":[{\"questionId\":" + questionId + ",\"picked\":" + picked
            + ",\"text\":null,\"correct\":null}]}";
    }

    private ResultActions saveMock(AppUser user, Exam exam, UUID mockId, String body) throws Exception {
        return mvc.perform(put("/api/exams/{id}/mocks/{mockId}", exam.id, mockId).with(as(user)).with(csrf())
            .contentType(APPLICATION_JSON).content(body));
    }

    private ResultActions answer(AppUser user, String body) throws Exception {
        return mvc.perform(post("/api/study/answer").with(as(user)).with(csrf())
            .contentType(APPLICATION_JSON).content(body));
    }

    private long idOf(ResultActions answered) throws Exception {
        return json.readTree(answered.andReturn().getResponse().getContentAsString()).get("id").asLong();
    }

    /* Each request has a persistence context of its own, and this test's transaction would otherwise keep
       one for all of them: what a request wrote is sent to the database and then forgotten, so the next
       one, and the assertions, read rows and not objects left in memory. */
    private void endOfRequest() {
        entityManager.flush();
        entityManager.clear();
    }

    private int count(String fromWhere, Object... args) {
        return jdbc.queryForObject("select count(*) from " + fromWhere, Integer.class, args);
    }

    /* a lecture with one topic and one multiple-choice question on it, due today */
    private Question questionIn(Course course, String fileHash) {
        Material lecture = new Material();
        lecture.course = course;
        lecture.filename = fileHash + ".pdf";
        lecture.fileHash = fileHash;
        lecture.status = MaterialStatus.INGESTED;
        materials.save(lecture);
        Concept concept = new Concept();
        concept.course = course;
        concept.material = lecture;
        concept.name = "sockets";
        concepts.save(concept);
        Question question = new Question();
        question.concept = concept;
        question.type = QuestionType.MC;
        question.prompt = "Which call makes a socket?";
        question.optionsJson = "[\"socket()\",\"bind()\"]";
        question.correctIndex = 0;
        questions.save(question);
        reviewStates.save(ReviewState.initial(concept, LocalDate.now()));
        return question;
    }

    private Exam examOn(Course course, String name) {
        Exam exam = new Exam();
        exam.course = course;
        exam.name = name;
        exam.date = LocalDate.now().plusDays(30);
        return exams.save(exam);
    }

    private Course course(AppUser owner, String name) {
        Course course = new Course();
        course.name = name;
        course.term = "Fall 2026";
        course.owner = owner;
        return courses.save(course);
    }

    private static RequestPostProcessor as(AppUser user) {
        return authentication(UsernamePasswordAuthenticationToken.authenticated(
            new SignedIn(user.id, user.username), null, List.of()));
    }
}
