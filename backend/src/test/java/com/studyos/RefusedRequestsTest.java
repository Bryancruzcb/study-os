package com.studyos;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.http.MediaType.APPLICATION_JSON;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.authentication;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.csrf;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.studyos.ai.AiClient;
import com.studyos.ai.AiException;
import com.studyos.auth.SignedIn;
import com.studyos.course.CourseService;
import com.studyos.domain.*;
import com.studyos.repo.*;
import com.studyos.study.StudyService;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.mock.mockito.MockBean;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;

/**
 * What a client can send that the server has to turn down itself, against a real database. A page that
 * saved a write while it had no connection drops one the server refuses with a 4xx and sends a 5xx again
 * for ever, so nothing in a request's body or its ids may come back as a server fault. The controller
 * tests mock the service; this is where a refusal the database would otherwise make is seen.
 *
 * <p>Nothing here runs in a test transaction, because a statement the database refuses ends the
 * transaction it is in. So this suite makes its own account and course, and removes them after.
 */
@SpringBootTest(properties = "app.titles.backfill-on-start=false")
@AutoConfigureMockMvc
@Tag("jpa")
class RefusedRequestsTest {
    static final String EMPTY_ANSWER = "That answer was empty. Pick an option or write an answer.";
    static final String TOO_LONG = "A written answer is 8000 characters at most.";
    static final String NULL_CHARACTER = "A written answer cannot contain a null character.";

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
    @Autowired JdbcTemplate jdbc;
    @Autowired ObjectMapper json;
    // a refusal has to come before any model call, and a mock proves none was made
    @MockBean AiClient ai;

    AppUser student;
    Course course;
    Concept concept;
    Question choice;
    Question written;
    Exam exam;

    @BeforeEach
    void aCourseWithOneQuestionOfEachKindAndAnExam() {
        student = new AppUser();
        student.username = "refused-" + UUID.randomUUID();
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
        lecture.fileHash = "refused-lecture";
        lecture.status = MaterialStatus.INGESTED;
        materials.save(lecture);
        concept = new Concept();
        concept.course = course;
        concept.material = lecture;
        concept.name = "threads";
        concepts.save(concept);
        choice = new Question();
        choice.concept = concept;
        choice.type = QuestionType.MC;
        choice.prompt = "What does a thread share with the other threads of its process?";
        choice.optionsJson = "[\"the address space\",\"the stack\"]";
        choice.correctIndex = 0;
        questions.save(choice);
        written = new Question();
        written.concept = concept;
        written.type = QuestionType.SHORT_ANSWER;
        written.prompt = "Why does each thread need its own stack?";
        written.modelAnswer = "Each thread has its own chain of calls.";
        written.rubric = "- names the call chain";
        questions.save(written);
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
    void aWrittenAnswerTooLongToStoreIsA400BeforeAnyModelCallOnEverySend() throws Exception {
        String tooLong = "a".repeat(8001);
        UUID clientId = UUID.randomUUID();

        refused(400, TOO_LONG, answer(Map.of("questionId", written.id, "answerText", tooLong)));
        // the copy a page marks itself and queues: refused the same way each time it is sent
        for (int send = 0; send < 2; send++) {
            refused(400, TOO_LONG, answer(Map.of("questionId", written.id, "answerText", tooLong,
                "selfCorrect", true, "clientId", clientId.toString())));
        }

        verifyNoInteractions(ai);
        assertEquals(0, count("attempt where question_id = ?", written.id));
    }

    @Test
    void aWrittenAnswerOfExactly8000CharactersIsStored() throws Exception {
        String longest = "a".repeat(8000);

        MockHttpServletResponse response = send(answer(Map.of("questionId", written.id, "answerText", longest,
            "selfCorrect", false)));

        assertEquals(200, response.getStatus(), response.getContentAsString());
        assertEquals(1, count("attempt where question_id = ? and length(given_answer) = 8000", written.id));
    }

    @ParameterizedTest
    @ValueSource(strings = {"", "   ", "\n\t "})
    void aBlankWrittenAnswerIsNoAnswer(String blank) throws Exception {
        refused(400, EMPTY_ANSWER, answer(Map.of("questionId", written.id, "answerText", blank)));

        verifyNoInteractions(ai);
        assertEquals(0, count("attempt where question_id = ?", written.id));
    }

    @Test
    void aWrittenAnswerTheDatabaseCannotHoldIsA400() throws Exception {
        refused(400, NULL_CHARACTER, answer(Map.of("questionId", written.id, "answerText", "a\u0000b",
            "selfCorrect", true)));
        refused(400, NULL_CHARACTER, answer(Map.of("questionId", written.id, "answerText", "a\u0000b")));

        verifyNoInteractions(ai);
        assertEquals(0, count("attempt where question_id = ?", written.id));
    }

    @Test
    void anAnswerOfTheWrongKindForItsQuestionIsA400() throws Exception {
        refused(400, "That question is multiple choice. Pick an option.",
            answer(Map.of("questionId", choice.id, "answerText", "the address space")));
        refused(400, "That question is multiple choice. Pick an option.",
            answer(Map.of("questionId", choice.id, "answerText", "the address space", "selfCorrect", true)));
        refused(400, "That question takes a written answer, not an option.",
            answer(Map.of("questionId", written.id, "answerIndex", 0)));
        refused(400, "That question takes a written answer, not an option.",
            answer(Map.of("questionId", written.id, "answerIndex", 0, "answerText", "its own calls")));

        verifyNoInteractions(ai);
        assertEquals(0, count("attempt where question_id in (?, ?)", choice.id, written.id));
    }

    @Test
    void anAnswerThatNamesNoQuestionIsNotAServerFault() throws Exception {
        MockHttpServletResponse response = send(answer(Map.of("answerIndex", 0)));

        assertEquals(404, response.getStatus(), response.getContentAsString());
    }

    @Test
    void anOptionThatIsNotOnTheQuestionIsAWrongAnswerNotAFault() throws Exception {
        for (int index : new int[] {-1, 99, Integer.MAX_VALUE}) {
            MockHttpServletResponse response = send(answer(Map.of("questionId", choice.id, "answerIndex", index)));
            assertEquals(200, response.getStatus(), response.getContentAsString());
            assertEquals("INCORRECT", json.readTree(response.getContentAsString()).get("verdict").asText());
        }
    }

    // ---- changing an answer's mark ------------------------------------------------------------------

    @Test
    void overridingAnAnswerNobodyHasMarkedYetIsA409() throws Exception {
        when(ai.grade(any(), any(), any(), any())).thenThrow(new AiException("the provider is down"));
        Attempt pending = studyService.answerShort(written.id, "its own calls", null);
        assertEquals(Verdict.PENDING, pending.verdict);

        refused(409, "That answer has not been marked yet. Mark it yourself first.",
            post("/api/study/attempts/{id}/override", pending.id));
    }

    @Test
    void markingAnAnswerThatIsAlreadyMarkedIsA409() throws Exception {
        Attempt marked = studyService.answerMc(choice.id, 0, null);

        refused(409, "That answer is already marked.",
            post("/api/study/attempts/{id}/self-grade", marked.id).contentType(APPLICATION_JSON)
                .content("{\"correct\":false}"));
        assertEquals("CORRECT", jdbc.queryForObject("select verdict from attempt where id = ?", String.class, marked.id));
    }

    @Test
    void changingAnAnswerThatIsNotTheTopicsNewestIsA409() throws Exception {
        Attempt older = studyService.answerMc(choice.id, 1, null);
        studyService.answerMc(choice.id, 0, null);

        refused(409, "Only the newest answer on a topic can be changed.",
            post("/api/study/attempts/{id}/override", older.id));
        assertEquals("INCORRECT", jdbc.queryForObject("select verdict from attempt where id = ?", String.class, older.id));
    }

    // ---- a mock exam --------------------------------------------------------------------------------

    @Test
    void aMockWithATimeTheDatabaseCannotHoldIsA400() throws Exception {
        UUID mockId = UUID.randomUUID();

        refused(400, "A mock exam's times cannot be before 1970.", mock(mockId,
            "-100000-01-01T00:00:00Z", "2026-01-01T10:27:40Z", "null"));
        refused(400, "A mock exam's times cannot be before 1970.", mock(mockId,
            "-100000-01-01T00:00:00Z", "-100000-01-01T00:20:00Z", "null"));

        assertEquals(0, count("mock_exam where id = ?", mockId));
    }

    @Test
    void aMockAnswerTheDatabaseCannotHoldIsA400() throws Exception {
        UUID mockId = UUID.randomUUID();

        refused(400, NULL_CHARACTER, mock(mockId, "2026-01-01T10:00:00Z", "2026-01-01T10:27:40Z", "\"a\\u0000b\""));

        assertEquals(0, count("mock_exam where id = ?", mockId));
    }

    @Test
    void aMockTimedByAClockThatWasNeverSetIsStillSaved() throws Exception {
        // a device with no clock set counts from 1970, and its mock is still the student's work
        MockHttpServletResponse response = send(mock(UUID.randomUUID(),
            "1970-01-01T00:00:05Z", "1970-01-01T00:20:05Z", "null"));

        assertEquals(200, response.getStatus(), response.getContentAsString());
    }

    private MockHttpServletRequestBuilder mock(UUID mockId, String startedAt, String finishedAt, String textJson) {
        return put("/api/exams/{id}/mocks/{mockId}", exam.id, mockId).contentType(APPLICATION_JSON)
            .content("{\"startedAt\":\"" + startedAt + "\",\"finishedAt\":\"" + finishedAt + "\",\"minutes\":30,"
                + "\"answers\":[{\"questionId\":" + written.id + ",\"picked\":null,\"text\":" + textJson
                + ",\"correct\":true}]}");
    }

    private MockHttpServletRequestBuilder answer(Map<String, Object> body) throws Exception {
        return post("/api/study/answer").contentType(APPLICATION_JSON).content(json.writeValueAsString(body));
    }

    private MockHttpServletResponse send(MockHttpServletRequestBuilder request) throws Exception {
        return mvc.perform(request.with(authentication(UsernamePasswordAuthenticationToken.authenticated(
            new SignedIn(student.id, student.username), null, List.of()))).with(csrf())).andReturn().getResponse();
    }

    private void refused(int status, String sentence, MockHttpServletRequestBuilder request) throws Exception {
        MockHttpServletResponse response = send(request);
        assertEquals(status, response.getStatus(), response.getContentAsString());
        assertEquals(sentence, json.readTree(response.getContentAsString()).get("error").asText());
    }

    private int count(String fromWhere, Object... args) {
        return jdbc.queryForObject("select count(*) from " + fromWhere, Integer.class, args);
    }
}
