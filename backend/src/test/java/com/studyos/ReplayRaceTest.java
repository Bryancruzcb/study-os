package com.studyos;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.springframework.http.MediaType.APPLICATION_JSON;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.authentication;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.csrf;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.studyos.ai.AiClient;
import com.studyos.auth.Owned;
import com.studyos.auth.SignedIn;
import com.studyos.course.CourseService;
import com.studyos.domain.*;
import com.studyos.mock.MockExamService;
import com.studyos.mock.MockExamService.MockRequest;
import com.studyos.mock.MockScoring;
import com.studyos.repo.*;
import com.studyos.study.StudyService;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Supplier;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.mock.mockito.MockBean;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.test.web.servlet.request.RequestPostProcessor;

/**
 * The same write arriving more than once at the same moment, against a real database. Nothing here runs
 * in a test transaction: each request commits or rolls back on its own, which is the only way the unique
 * index on an answer's id and the primary key on a mock's id get to settle who wins. So this suite makes
 * its own account and course, and removes them when it is done.
 */
@SpringBootTest(properties = "app.titles.backfill-on-start=false")
@AutoConfigureMockMvc
@Tag("jpa")
class ReplayRaceTest {
    static final int COPIES = 4;

    @Autowired MockMvc mvc;
    @Autowired AppUserRepo users;
    @Autowired CourseRepo courses;
    @Autowired MaterialRepo materials;
    @Autowired ConceptRepo concepts;
    @Autowired QuestionRepo questions;
    @Autowired ReviewStateRepo reviewStates;
    @Autowired ExamRepo exams;
    @Autowired CourseService courseService;
    @Autowired StudyService studyService;
    @Autowired MockExamService mocks;
    @Autowired Owned owned;
    @Autowired JdbcTemplate jdbc;
    @Autowired ObjectMapper json;
    // nothing here may reach the provider, and a mock proves it
    @MockBean AiClient ai;

    AppUser student;
    Course course;
    Concept concept;
    Question question;
    Exam exam;

    @BeforeEach
    void aCourseWithOneQuestionDueTodayAndAnExam() {
        student = new AppUser();
        student.username = "race-" + UUID.randomUUID();
        student.passwordHash = "{noop}not-used-here";
        student.createdAt = Instant.now();
        users.save(student);
        course = new Course();
        course.name = "CS 149";
        course.term = "Fall 2026";
        course.owner = student;
        courses.save(course);
        Material lecture = new Material();
        lecture.course = course;
        lecture.filename = "Lecture 1.pdf";
        lecture.fileHash = "race-lecture";
        lecture.status = MaterialStatus.INGESTED;
        materials.save(lecture);
        concept = new Concept();
        concept.course = course;
        concept.material = lecture;
        concept.name = "threads";
        concepts.save(concept);
        question = new Question();
        question.concept = concept;
        question.type = QuestionType.MC;
        question.prompt = "What does a thread share with the other threads of its process?";
        question.optionsJson = "[\"the address space\",\"the stack\"]";
        question.correctIndex = 0;
        questions.save(question);
        reviewStates.save(ReviewState.initial(concept, LocalDate.now()));
        exam = new Exam();
        exam.course = course;
        exam.name = "Midterm";
        exam.date = LocalDate.now().plusDays(30);
        exam.lectures.add(lecture);
        exams.save(exam);
    }

    @AfterEach
    void removeTheCourseAndTheAccount() {
        courseService.delete(courses.findById(course.id).orElseThrow());
        users.deleteById(student.id);
    }

    // ---- a study answer -----------------------------------------------------------------------------

    @Test
    void copiesOfOneAnswerSentAtOnceEndAsOneAttemptAndEveryCopyGetsItsResult() throws Exception {
        UUID clientId = UUID.randomUUID();
        String body = "{\"questionId\":" + question.id + ",\"answerIndex\":0,\"clientId\":\"" + clientId + "\"}";

        List<JsonNode> results = allAtOnce(() -> post("/api/study/answer").contentType(APPLICATION_JSON).content(body));

        assertEquals(1, count("attempt where client_id = ?", clientId));
        long stored = jdbc.queryForObject("select id from attempt where client_id = ?", Long.class, clientId);
        for (JsonNode result : results) {
            assertEquals(stored, result.get("id").asLong());
            assertEquals("CORRECT", result.get("verdict").asText());
            assertEquals(results.get(0), result);
        }
        // every copy but one was rolled back whole: the schedule moved for one right answer, not for four
        ReviewState schedule = reviewStates.findByConceptId(concept.id).orElseThrow();
        assertEquals(1, schedule.streak);
        assertEquals(3, schedule.intervalDays);
        verifyNoInteractions(ai);
    }

    @Test
    void anAnswerTheIndexRefusesComesBackAsTheOneThatGotInFirstAndChangesNothing() {
        UUID clientId = UUID.randomUUID();
        Attempt winner = studyService.answerMc(question.id, 0, clientId);
        // the losing copy looked before the winner was committed, so it saw nothing and went on to write;
        // it even picks the wrong option, which would reset the schedule if any of its work were kept
        AtomicBoolean looked = new AtomicBoolean();
        Attempt result = ReplaySafe.once(
            () -> looked.getAndSet(true) ? owned.attemptByClientId(student.id, clientId) : Optional.empty(),
            () -> studyService.answerMc(question.id, 1, clientId));

        assertEquals(winner.id, result.id);
        assertEquals(Verdict.CORRECT, result.verdict);
        assertEquals(1, count("attempt where question_id = ?", question.id));
        ReviewState schedule = reviewStates.findByConceptId(concept.id).orElseThrow();
        assertEquals(1, schedule.streak);
        assertEquals(3, schedule.intervalDays);
    }

    // ---- a mock exam --------------------------------------------------------------------------------

    @Test
    void copiesOfOneMockSentAtOnceEndAsOneMockAndEveryCopyGetsIt() throws Exception {
        UUID mockId = UUID.randomUUID();
        String body = "{\"startedAt\":\"2026-01-01T10:00:00Z\",\"finishedAt\":\"2026-01-01T10:27:40Z\",\"minutes\":30,"
            + "\"answers\":[{\"questionId\":" + question.id + ",\"picked\":0,\"text\":null,\"correct\":null}]}";

        List<JsonNode> results = allAtOnce(() -> put("/api/exams/{id}/mocks/{mockId}", exam.id, mockId)
            .contentType(APPLICATION_JSON).content(body));

        assertEquals(1, count("mock_exam where id = ?", mockId));
        assertEquals(1, count("mock_answer where mock_exam_id = ?", mockId));
        for (JsonNode result : results) {
            assertEquals(mockId.toString(), result.get("id").asText());
            assertEquals(1, result.get("correct").asInt());
            assertEquals(results.get(0), result);
        }
    }

    @Test
    void aMockThePrimaryKeyRefusesComesBackAsTheOneThatGotInFirst() {
        UUID mockId = UUID.randomUUID();
        Instant started = Instant.parse("2026-01-01T10:00:00Z");
        Instant finished = Instant.parse("2026-01-01T10:27:40Z");
        MockExam winner = mocks.record(exam, mockId, new MockRequest(started, finished, 30,
            List.of(new MockScoring.Given(question.id, 0, null, null))));
        AtomicBoolean looked = new AtomicBoolean();
        MockExam result = ReplaySafe.once(
            () -> looked.getAndSet(true) ? owned.mock(student.id, exam.id, mockId) : Optional.empty(),
            () -> mocks.record(exam, mockId, new MockRequest(started, finished, 45,
                List.of(new MockScoring.Given(question.id, 1, null, null)))));

        assertEquals(winner.id, result.id);
        assertEquals(30, result.minutes);
        assertEquals(1, result.correct);
        assertEquals(1, count("mock_exam where exam_id = ?", exam.id));
        assertEquals(1, count("mock_answer where mock_exam_id = ?", mockId));
    }

    /* The same request from several threads, let go together. Every copy must answer 200. */
    private List<JsonNode> allAtOnce(Supplier<MockHttpServletRequestBuilder> request) throws Exception {
        ExecutorService pool = Executors.newFixedThreadPool(COPIES);
        CountDownLatch start = new CountDownLatch(1);
        try {
            List<Future<MvcResult>> sent = new ArrayList<>();
            for (int i = 0; i < COPIES; i++) {
                sent.add(pool.submit(() -> {
                    start.await();
                    return mvc.perform(request.get().with(asTheStudent()).with(csrf())).andReturn();
                }));
            }
            start.countDown();
            List<JsonNode> bodies = new ArrayList<>();
            for (Future<MvcResult> copy : sent) {
                MockHttpServletResponse response = copy.get(60, TimeUnit.SECONDS).getResponse();
                assertEquals(200, response.getStatus(), response.getContentAsString());
                bodies.add(json.readTree(response.getContentAsString()));
            }
            return bodies;
        } finally {
            pool.shutdownNow();
        }
    }

    private RequestPostProcessor asTheStudent() {
        return authentication(UsernamePasswordAuthenticationToken.authenticated(
            new SignedIn(student.id, student.username), null, List.of()));
    }

    private int count(String fromWhere, Object... args) {
        return jdbc.queryForObject("select count(*) from " + fromWhere, Integer.class, args);
    }
}
