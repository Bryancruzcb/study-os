package com.studyos.study;

import static org.hamcrest.Matchers.nullValue;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

import com.studyos.auth.Owned;
import com.studyos.auth.SignedInMvc;
import com.studyos.domain.*;
import java.time.LocalDate;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.WebMvcTest;
import org.springframework.boot.test.mock.mockito.MockBean;
import org.springframework.context.annotation.Import;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpStatus;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.web.server.ResponseStatusException;

@WebMvcTest(StudyController.class)
@Import(SignedInMvc.class)
class StudyControllerTest {
    @Autowired MockMvc mvc;
    @MockBean StudyService studyService;
    @MockBean Owned owned;

    @Test
    void anotherAccountsQuestionCannotBeAnswered() throws Exception {
        when(owned.question(SignedInMvc.ME.id(), 9L)).thenThrow(new ResponseStatusException(HttpStatus.NOT_FOUND));
        mvc.perform(post("/api/study/answer")
                .contentType("application/json")
                .content("{\"questionId\":9,\"answerIndex\":2}"))
            .andExpect(status().isNotFound());
        verifyNoInteractions(studyService);
    }

    @Test
    void nextReturns204WhenNothingDue() throws Exception {
        when(studyService.next(1L)).thenReturn(Optional.empty());
        mvc.perform(get("/api/study/next").param("courseId", "1"))
            .andExpect(status().isNoContent());
    }

    @Test
    void nextReturnsQuestionViewWithoutAnswerKey() throws Exception {
        Question q = new Question();
        q.id = 9L;
        q.type = QuestionType.MC;
        q.prompt = "Steps in the TCP handshake?";
        q.optionsJson = "[\"1\",\"2\",\"3\",\"4\"]";
        q.correctIndex = 2;
        q.sourcePages = "3";
        q.concept = new Concept();
        q.concept.id = 4L;
        q.concept.name = "TCP handshake";
        q.concept.material = new Material();
        q.concept.material.filename = "Lecture 3.pdf";
        q.concept.material.title = "The TCP handshake";
        when(studyService.next(1L)).thenReturn(Optional.of(q));
        mvc.perform(get("/api/study/next").param("courseId", "1"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.id").value(9))
            .andExpect(jsonPath("$.conceptId").value(4))
            .andExpect(jsonPath("$.topic").value("TCP handshake"))
            .andExpect(jsonPath("$.lecture").value("Lecture 3.pdf"))
            .andExpect(jsonPath("$.lectureTitle").value("The TCP handshake"))
            .andExpect(jsonPath("$.type").value("MC"))
            .andExpect(jsonPath("$.prompt").value("Steps in the TCP handshake?"))
            .andExpect(jsonPath("$.options[0]").value("1"))
            .andExpect(jsonPath("$.options.length()").value(4))
            .andExpect(jsonPath("$.sourcePages").value("3"))
            .andExpect(jsonPath("$.correctIndex").doesNotExist())
            .andExpect(jsonPath("$.modelAnswer").doesNotExist());
    }

    @Test
    void mcAnswerRoutesToService() throws Exception {
        Question q = new Question();
        q.type = QuestionType.MC;
        q.optionsJson = "[\"1\",\"2\",\"3\",\"4\"]";
        q.correctIndex = 2;
        Attempt a = new Attempt();
        a.id = 4L;
        a.question = q;
        a.verdict = Verdict.CORRECT;
        when(owned.question(SignedInMvc.ME.id(), 9L)).thenReturn(q);
        when(studyService.answerMc(9L, 2, null)).thenReturn(a);
        mvc.perform(post("/api/study/answer")
                .contentType("application/json")
                .content("{\"questionId\":9,\"answerIndex\":2}"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.verdict").value("CORRECT"))
            .andExpect(jsonPath("$.answerKey").value("3"))
            .andExpect(jsonPath("$.correctIndex").doesNotExist());
    }

    @Test
    void shortAnswerResultIncludesTheModelAnswerOnlyAfterSubmission() throws Exception {
        Question q = new Question();
        q.type = QuestionType.SHORT_ANSWER;
        q.modelAnswer = "SYN, SYN-ACK, ACK";
        Attempt a = new Attempt();
        a.id = 5L;
        a.question = q;
        a.verdict = Verdict.INCORRECT;
        when(owned.question(SignedInMvc.ME.id(), 10L)).thenReturn(q);
        when(studyService.answerShort(10L, "SYN then ACK", null)).thenReturn(a);
        mvc.perform(post("/api/study/answer")
                .contentType("application/json")
                .content("{\"questionId\":10,\"answerText\":\"SYN then ACK\"}"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.answerKey").value("SYN, SYN-ACK, ACK"));
    }

    // ---- today's queue ------------------------------------------------------------------------------

    private static Question question(long id, QuestionType type) {
        Question q = new Question();
        q.id = id;
        q.type = type;
        q.prompt = "prompt " + id;
        q.sourcePages = "3";
        q.concept = new Concept();
        q.concept.id = 4L;
        q.concept.name = "TCP handshake";
        q.concept.material = new Material();
        q.concept.material.id = 7L;
        q.concept.material.filename = "Lecture 3.pdf";
        q.concept.material.title = "The TCP handshake";
        if (type == QuestionType.MC) {
            q.optionsJson = "[\"1\",\"2\",\"3\",\"4\"]";
            q.correctIndex = 2;
        } else {
            q.modelAnswer = "SYN, SYN-ACK, ACK";
            q.rubric = "- names all three segments";
        }
        return q;
    }

    @Test
    void theQueueIsTheDayAndItsQuestionsInAskingOrderWithoutAnyKey() throws Exception {
        when(studyService.queue(1L)).thenReturn(new StudyService.Today(LocalDate.of(2026, 11, 21),
            List.of(question(12L, QuestionType.SHORT_ANSWER), question(9L, QuestionType.MC))));

        mvc.perform(get("/api/study/queue").param("courseId", "1"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.length()").value(2))
            .andExpect(jsonPath("$.day").value("2026-11-21"))
            .andExpect(jsonPath("$.questions.length()").value(2))
            .andExpect(jsonPath("$.questions[0].id").value(12))
            .andExpect(jsonPath("$.questions[0].type").value("SHORT_ANSWER"))
            .andExpect(jsonPath("$.questions[0].modelAnswer").doesNotExist())
            .andExpect(jsonPath("$.questions[0].rubric").doesNotExist())
            .andExpect(jsonPath("$.questions[1].id").value(9))
            .andExpect(jsonPath("$.questions[1].conceptId").value(4))
            .andExpect(jsonPath("$.questions[1].topic").value("TCP handshake"))
            .andExpect(jsonPath("$.questions[1].lecture").value("Lecture 3.pdf"))
            .andExpect(jsonPath("$.questions[1].lectureTitle").value("The TCP handshake"))
            .andExpect(jsonPath("$.questions[1].lectureId").value(7))
            .andExpect(jsonPath("$.questions[1].type").value("MC"))
            .andExpect(jsonPath("$.questions[1].prompt").value("prompt 9"))
            .andExpect(jsonPath("$.questions[1].options.length()").value(4))
            .andExpect(jsonPath("$.questions[1].sourcePages").value("3"))
            .andExpect(jsonPath("$.questions[1].correctIndex").doesNotExist());
    }

    @Test
    void theQueueIsAnEmptyListWhenNothingIsDue() throws Exception {
        when(studyService.queue(1L)).thenReturn(new StudyService.Today(LocalDate.of(2026, 11, 21), List.of()));

        mvc.perform(get("/api/study/queue").param("courseId", "1"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.day").value("2026-11-21"))
            .andExpect(jsonPath("$.questions.length()").value(0));
    }

    @Test
    void anotherAccountsQueueCannotBeRead() throws Exception {
        when(owned.course(SignedInMvc.ME.id(), 1L)).thenThrow(new ResponseStatusException(HttpStatus.NOT_FOUND));

        mvc.perform(get("/api/study/queue").param("courseId", "1")).andExpect(status().isNotFound());
        verifyNoInteractions(studyService);
    }

    // ---- an answer with the browser's id ------------------------------------------------------------

    static final UUID CLIENT_ID = UUID.fromString("7b0c2a1e-5d0f-4f7e-9a51-2f6f3d1c8e11");

    private static Attempt attempt(long id, Question q, Verdict verdict, Double score) {
        Attempt a = new Attempt();
        a.id = id;
        a.question = q;
        a.verdict = verdict;
        a.score = score;
        a.clientId = CLIENT_ID;
        return a;
    }

    private static String mcAnswerWithId() {
        return "{\"questionId\":9,\"answerIndex\":2,\"clientId\":\"" + CLIENT_ID + "\"}";
    }

    @Test
    void anAnswerWithNoIdLooksNothingUp() throws Exception {
        Question q = question(9L, QuestionType.MC);
        when(owned.question(SignedInMvc.ME.id(), 9L)).thenReturn(q);
        when(studyService.answerMc(9L, 2, null)).thenReturn(attempt(4L, q, Verdict.CORRECT, 1.0));

        mvc.perform(post("/api/study/answer").contentType("application/json")
                .content("{\"questionId\":9,\"answerIndex\":2}"))
            .andExpect(status().isOk());
        verify(owned, never()).attemptByClientId(any(), any());
    }

    @Test
    void aNewIdIsRecordedWithTheAnswer() throws Exception {
        Question q = question(9L, QuestionType.MC);
        when(owned.question(SignedInMvc.ME.id(), 9L)).thenReturn(q);
        when(owned.attemptByClientId(SignedInMvc.ME.id(), CLIENT_ID)).thenReturn(Optional.empty());
        when(studyService.answerMc(9L, 2, CLIENT_ID)).thenReturn(attempt(4L, q, Verdict.CORRECT, 1.0));

        mvc.perform(post("/api/study/answer").contentType("application/json").content(mcAnswerWithId()))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.length()").value(5))
            .andExpect(jsonPath("$.id").value(4))
            .andExpect(jsonPath("$.verdict").value("CORRECT"))
            .andExpect(jsonPath("$.score").value(1.0))
            .andExpect(jsonPath("$.answerKey").value("3"))
            .andExpect(jsonPath("$.clientId").doesNotExist());
        verify(studyService).answerMc(9L, 2, CLIENT_ID);
    }

    @Test
    void aReplayedAnswerGetsTheStoredResultAndWritesNothing() throws Exception {
        Question q = question(9L, QuestionType.MC);
        when(owned.question(SignedInMvc.ME.id(), 9L)).thenReturn(q);
        when(owned.attemptByClientId(SignedInMvc.ME.id(), CLIENT_ID))
            .thenReturn(Optional.of(attempt(4L, q, Verdict.INCORRECT, 0.0)));

        // the replay even picks another option: the first answer stands
        mvc.perform(post("/api/study/answer").contentType("application/json").content(mcAnswerWithId()))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.id").value(4))
            .andExpect(jsonPath("$.verdict").value("INCORRECT"))
            .andExpect(jsonPath("$.score").value(0.0))
            .andExpect(jsonPath("$.answerKey").value("3"));
        verifyNoInteractions(studyService);
    }

    @Test
    void twoCopiesAtTheSameMomentBothGetTheOneAttempt() throws Exception {
        Question q = question(9L, QuestionType.MC);
        when(owned.question(SignedInMvc.ME.id(), 9L)).thenReturn(q);
        // not saved when this copy looked; the other copy's insert landed first and the unique index refused this one
        when(owned.attemptByClientId(SignedInMvc.ME.id(), CLIENT_ID))
            .thenReturn(Optional.empty())
            .thenReturn(Optional.of(attempt(4L, q, Verdict.CORRECT, 1.0)));
        when(studyService.answerMc(9L, 2, CLIENT_ID))
            .thenThrow(new DataIntegrityViolationException("duplicate key value violates unique constraint"));

        mvc.perform(post("/api/study/answer").contentType("application/json").content(mcAnswerWithId()))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.id").value(4))
            .andExpect(jsonPath("$.verdict").value("CORRECT"));
        verify(studyService, times(1)).answerMc(9L, 2, CLIENT_ID);
    }

    @Test
    void anIdAnotherAccountsAnswerHoldsIsA404AndNothingOfItComesBack() throws Exception {
        when(owned.question(SignedInMvc.ME.id(), 9L)).thenReturn(question(9L, QuestionType.MC));
        when(owned.attemptByClientId(SignedInMvc.ME.id(), CLIENT_ID))
            .thenThrow(new ResponseStatusException(HttpStatus.NOT_FOUND));

        mvc.perform(post("/api/study/answer").contentType("application/json").content(mcAnswerWithId()))
            .andExpect(status().isNotFound())
            .andExpect(jsonPath("$.id").doesNotExist())
            .andExpect(jsonPath("$.verdict").doesNotExist())
            .andExpect(jsonPath("$.answerKey").doesNotExist());
        verifyNoInteractions(studyService);
    }

    @Test
    void anIdThatIsNotAUuidIsA400() throws Exception {
        mvc.perform(post("/api/study/answer").contentType("application/json")
                .content("{\"questionId\":9,\"answerIndex\":2,\"clientId\":\"not-a-uuid\"}"))
            .andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.error").value("That request wasn't valid."));
        verifyNoInteractions(studyService);
    }

    // ---- a written answer the student marked --------------------------------------------------------

    @Test
    void aSelfMarkedWrittenAnswerIsRecordedWithoutTheGrader() throws Exception {
        Question q = question(10L, QuestionType.SHORT_ANSWER);
        when(owned.question(SignedInMvc.ME.id(), 10L)).thenReturn(q);
        when(owned.attemptByClientId(SignedInMvc.ME.id(), CLIENT_ID)).thenReturn(Optional.empty());
        when(studyService.answerSelfMarked(10L, "SYN, SYN-ACK, ACK", true, CLIENT_ID))
            .thenReturn(attempt(6L, q, Verdict.CORRECT, 1.0));

        mvc.perform(post("/api/study/answer").contentType("application/json")
                .content("{\"questionId\":10,\"answerText\":\"SYN, SYN-ACK, ACK\",\"selfCorrect\":true,"
                    + "\"clientId\":\"" + CLIENT_ID + "\"}"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.id").value(6))
            .andExpect(jsonPath("$.verdict").value("CORRECT"))
            .andExpect(jsonPath("$.score").value(1.0))
            .andExpect(jsonPath("$.feedback").value(nullValue()))
            .andExpect(jsonPath("$.answerKey").value("SYN, SYN-ACK, ACK"));
        verify(studyService, never()).answerShort(any(), any(), any());
    }

    @Test
    void aSelfMarkOfWrongIsRecordedAsWrongAndNeedsNoId() throws Exception {
        Question q = question(10L, QuestionType.SHORT_ANSWER);
        when(owned.question(SignedInMvc.ME.id(), 10L)).thenReturn(q);
        when(studyService.answerSelfMarked(10L, "SYN then ACK", false, null))
            .thenReturn(attempt(6L, q, Verdict.INCORRECT, 0.0));

        mvc.perform(post("/api/study/answer").contentType("application/json")
                .content("{\"questionId\":10,\"answerText\":\"SYN then ACK\",\"selfCorrect\":false}"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.verdict").value("INCORRECT"))
            .andExpect(jsonPath("$.score").value(0.0));
        verify(studyService).answerSelfMarked(10L, "SYN then ACK", false, null);
        verify(studyService, never()).answerShort(any(), any(), any());
    }

    @Test
    void aSelfMarkIsNotReadOnMultipleChoice() throws Exception {
        Question q = question(9L, QuestionType.MC);
        when(owned.question(SignedInMvc.ME.id(), 9L)).thenReturn(q);
        when(studyService.answerMc(9L, 1, null)).thenReturn(attempt(4L, q, Verdict.INCORRECT, 0.0));

        // marked right by the page, but the option picked is not the key: the server's marking is the result
        mvc.perform(post("/api/study/answer").contentType("application/json")
                .content("{\"questionId\":9,\"answerIndex\":1,\"selfCorrect\":true}"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.verdict").value("INCORRECT"));
        verify(studyService).answerMc(9L, 1, null);
        verify(studyService, never()).answerSelfMarked(any(), any(), anyBoolean(), any());
    }

    // ---- an answer of the wrong kind for its question -------------------------------------------------

    static final String NEEDS_AN_OPTION = "That question is multiple choice. Pick an option.";
    static final String NEEDS_TEXT = "That question takes a written answer, not an option.";

    @Test
    void textSentForAMultipleChoiceQuestionIsA400WhetherOrNotItCarriesAMark() throws Exception {
        when(owned.question(SignedInMvc.ME.id(), 9L)).thenReturn(question(9L, QuestionType.MC));

        for (String body : List.of("{\"questionId\":9,\"answerText\":\"3\",\"selfCorrect\":true}",
                "{\"questionId\":9,\"answerText\":\"3\"}")) {
            mvc.perform(post("/api/study/answer").contentType("application/json").content(body))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.length()").value(1))
                .andExpect(jsonPath("$.error").value(NEEDS_AN_OPTION));
        }
        verifyNoInteractions(studyService);
    }

    @Test
    void anOptionSentForAWrittenQuestionIsA400() throws Exception {
        when(owned.question(SignedInMvc.ME.id(), 10L)).thenReturn(question(10L, QuestionType.SHORT_ANSWER));

        for (String body : List.of("{\"questionId\":10,\"answerIndex\":2}",
                "{\"questionId\":10,\"answerIndex\":2,\"answerText\":\"SYN then ACK\",\"selfCorrect\":true}")) {
            mvc.perform(post("/api/study/answer").contentType("application/json").content(body))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value(NEEDS_TEXT));
        }
        verifyNoInteractions(studyService);
    }

    // ---- a written answer too long to store ------------------------------------------------------------

    static final String TOO_LONG = "A written answer is 8000 characters at most.";

    @Test
    void aWrittenAnswerOver8000CharactersIsA400AndNeverReachesTheGrader() throws Exception {
        when(owned.question(SignedInMvc.ME.id(), 10L)).thenReturn(question(10L, QuestionType.SHORT_ANSWER));
        when(owned.attemptByClientId(SignedInMvc.ME.id(), CLIENT_ID)).thenReturn(Optional.empty());
        String tooLong = "a".repeat(8001);

        // as the page sends it for grading, and as it sends the copy the student marked
        for (String body : List.of("{\"questionId\":10,\"answerText\":\"" + tooLong + "\"}",
                "{\"questionId\":10,\"answerText\":\"" + tooLong + "\",\"selfCorrect\":true,\"clientId\":\""
                    + CLIENT_ID + "\"}")) {
            mvc.perform(post("/api/study/answer").contentType("application/json").content(body))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.length()").value(1))
                .andExpect(jsonPath("$.error").value(TOO_LONG));
        }
        // the service is what calls the grader and the database: neither was reached
        verifyNoInteractions(studyService);
    }

    @Test
    void aWrittenAnswerOfExactly8000CharactersGoesToTheGrader() throws Exception {
        Question q = question(10L, QuestionType.SHORT_ANSWER);
        when(owned.question(SignedInMvc.ME.id(), 10L)).thenReturn(q);
        String longest = "a".repeat(8000);
        when(studyService.answerShort(10L, longest, null)).thenReturn(attempt(6L, q, Verdict.CORRECT, 1.0));

        mvc.perform(post("/api/study/answer").contentType("application/json")
                .content("{\"questionId\":10,\"answerText\":\"" + longest + "\"}"))
            .andExpect(status().isOk());
        verify(studyService).answerShort(10L, longest, null);
    }

    // ---- an answer with nothing in it ----------------------------------------------------------------

    static final String EMPTY_ANSWER = "That answer was empty. Pick an option or write an answer.";

    @Test
    void anAnswerWithNoOptionAndNoTextIsRefusedAsA400WithASentence() throws Exception {
        when(owned.question(SignedInMvc.ME.id(), 9L)).thenReturn(question(9L, QuestionType.MC));

        mvc.perform(post("/api/study/answer").contentType("application/json").content("{\"questionId\":9}"))
            .andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.length()").value(1))
            .andExpect(jsonPath("$.error").value(EMPTY_ANSWER));
        verifyNoInteractions(studyService);
    }

    @ParameterizedTest
    @ValueSource(strings = {"null", "\"\"", "\"   \"", "\"\\n\\t \""})
    void anEmptyWrittenAnswerIsRefusedTheSameWay(String noText) throws Exception {
        when(owned.question(SignedInMvc.ME.id(), 10L)).thenReturn(question(10L, QuestionType.SHORT_ANSWER));

        // no text, empty text and text that is only spaces are all nothing written
        mvc.perform(post("/api/study/answer").contentType("application/json")
                .content("{\"questionId\":10,\"answerIndex\":null,\"answerText\":" + noText + ",\"selfCorrect\":null}"))
            .andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.error").value(EMPTY_ANSWER));
        verifyNoInteractions(studyService);
    }

    @Test
    void aBlankWrittenAnswerTheStudentMarkedIsStillAnAnswer() throws Exception {
        Question q = question(10L, QuestionType.SHORT_ANSWER);
        when(owned.question(SignedInMvc.ME.id(), 10L)).thenReturn(q);
        when(studyService.answerSelfMarked(10L, "", false, null)).thenReturn(attempt(6L, q, Verdict.INCORRECT, 0.0));

        mvc.perform(post("/api/study/answer").contentType("application/json")
                .content("{\"questionId\":10,\"answerText\":\"\",\"selfCorrect\":false}"))
            .andExpect(status().isOk());
        verify(studyService).answerSelfMarked(10L, "", false, null);
    }

    @Test
    void aSelfMarkAloneOnMultipleChoiceIsNotAnAnswer() throws Exception {
        when(owned.question(SignedInMvc.ME.id(), 9L)).thenReturn(question(9L, QuestionType.MC));

        // the mark is not read on multiple choice, so nothing usable is left
        mvc.perform(post("/api/study/answer").contentType("application/json")
                .content("{\"questionId\":9,\"selfCorrect\":true}"))
            .andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.error").value(EMPTY_ANSWER));
        verifyNoInteractions(studyService);
    }

    @Test
    void aSelfMarkAloneOnAWrittenQuestionIsStillAnAnswer() throws Exception {
        Question q = question(10L, QuestionType.SHORT_ANSWER);
        when(owned.question(SignedInMvc.ME.id(), 10L)).thenReturn(q);
        when(studyService.answerSelfMarked(10L, null, false, null)).thenReturn(attempt(6L, q, Verdict.INCORRECT, 0.0));

        // the student wrote nothing and marked it wrong: that is a mark, so it is recorded
        mvc.perform(post("/api/study/answer").contentType("application/json")
                .content("{\"questionId\":10,\"selfCorrect\":false}"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.verdict").value("INCORRECT"));
        verify(studyService).answerSelfMarked(10L, null, false, null);
    }

    @Test
    void anEmptyAnswerSentWithAnIdIsRefusedOnEverySendAndNeverStored() throws Exception {
        when(owned.question(SignedInMvc.ME.id(), 9L)).thenReturn(question(9L, QuestionType.MC));
        when(owned.attemptByClientId(SignedInMvc.ME.id(), CLIENT_ID)).thenReturn(Optional.empty());
        String body = "{\"questionId\":9,\"clientId\":\"" + CLIENT_ID + "\"}";

        // a page that queued it offline sends it once, is refused, and drops it; a second send fares the same
        for (int send = 0; send < 2; send++) {
            mvc.perform(post("/api/study/answer").contentType("application/json").content(body))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value(EMPTY_ANSWER));
        }
        verifyNoInteractions(studyService);
    }
}
