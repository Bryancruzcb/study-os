package com.studyos.mock;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

import com.studyos.auth.Owned;
import com.studyos.auth.SignedInMvc;
import com.studyos.domain.Course;
import com.studyos.domain.Exam;
import com.studyos.domain.MockExam;
import com.studyos.mock.MockExamService.MockRequest;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.WebMvcTest;
import org.springframework.boot.test.mock.mockito.MockBean;
import org.springframework.context.annotation.Import;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.web.server.ResponseStatusException;

@WebMvcTest(MockExamController.class)
@Import(SignedInMvc.class)
class MockExamControllerTest {
    static final UUID MOCK_ID = UUID.fromString("7b0c2a1e-5d0f-4f7e-9a51-2f6f3d1c8e11");
    static final String URL = "/api/exams/3/mocks/" + MOCK_ID;
    static final String BODY = "{\"startedAt\":\"2026-11-21T18:00:00Z\",\"finishedAt\":\"2026-11-21T18:27:40Z\","
        + "\"minutes\":30,\"answers\":[{\"questionId\":501,\"picked\":2,\"text\":null,\"correct\":null},"
        + "{\"questionId\":502,\"picked\":null,\"text\":\"SYN, SYN-ACK, ACK\",\"correct\":true}]}";

    @Autowired MockMvc mvc;
    @MockBean MockExamService mocks;
    @MockBean Owned owned;

    Exam exam = new Exam();

    @BeforeEach
    void anExamOfMine() {
        exam.id = 3L;
        exam.course = new Course();
        exam.course.id = 1L;
        when(owned.exam(SignedInMvc.ME.id(), 3L)).thenReturn(exam);
        when(owned.mock(SignedInMvc.ME.id(), 3L, MOCK_ID)).thenReturn(Optional.empty());
    }

    private MockExam saved(UUID id, String finishedAt, int correct, int total) {
        MockExam mock = new MockExam();
        mock.id = id;
        mock.exam = exam;
        mock.startedAt = Instant.parse("2026-11-21T18:00:00Z");
        mock.finishedAt = Instant.parse(finishedAt);
        mock.minutes = 30;
        mock.total = total;
        mock.correct = correct;
        mock.createdAt = Instant.parse("2026-11-21T18:27:41Z");
        return mock;
    }

    @Test
    void aFinishedMockIsSavedAndComesBackWithItsScore() throws Exception {
        when(mocks.record(eq(exam), eq(MOCK_ID), any())).thenReturn(saved(MOCK_ID, "2026-11-21T18:27:40Z", 14, 20));

        mvc.perform(put(URL).contentType(MediaType.APPLICATION_JSON).content(BODY))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.length()").value(8))
            .andExpect(jsonPath("$.id").value(MOCK_ID.toString()))
            .andExpect(jsonPath("$.examId").value(3))
            .andExpect(jsonPath("$.startedAt").value("2026-11-21T18:00:00Z"))
            .andExpect(jsonPath("$.finishedAt").value("2026-11-21T18:27:40Z"))
            .andExpect(jsonPath("$.minutes").value(30))
            .andExpect(jsonPath("$.total").value(20))
            .andExpect(jsonPath("$.correct").value(14))
            .andExpect(jsonPath("$.percent").value(70));

        ArgumentCaptor<MockRequest> sent = ArgumentCaptor.forClass(MockRequest.class);
        verify(mocks).record(eq(exam), eq(MOCK_ID), sent.capture());
        MockRequest request = sent.getValue();
        assertEquals(Instant.parse("2026-11-21T18:00:00Z"), request.startedAt());
        assertEquals(Instant.parse("2026-11-21T18:27:40Z"), request.finishedAt());
        assertEquals(30, request.minutes());
        assertEquals(List.of(new MockScoring.Given(501L, 2, null, null),
            new MockScoring.Given(502L, null, "SYN, SYN-ACK, ACK", true)), request.answers());
    }

    @Test
    void aSecondPutOfASavedIdReturnsTheSavedMockAndWritesNothing() throws Exception {
        when(owned.mock(SignedInMvc.ME.id(), 3L, MOCK_ID))
            .thenReturn(Optional.of(saved(MOCK_ID, "2026-11-21T18:27:40Z", 14, 20)));

        // a different body the second time: the first save stands
        mvc.perform(put(URL).contentType(MediaType.APPLICATION_JSON)
                .content("{\"startedAt\":\"2026-11-21T18:00:00Z\",\"finishedAt\":\"2026-11-21T18:10:00Z\","
                    + "\"minutes\":10,\"answers\":[{\"questionId\":501,\"picked\":0}]}"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.id").value(MOCK_ID.toString()))
            .andExpect(jsonPath("$.minutes").value(30))
            .andExpect(jsonPath("$.correct").value(14))
            .andExpect(jsonPath("$.total").value(20));
        verifyNoInteractions(mocks);
    }

    @Test
    void twoCopiesAtTheSameMomentBothGetTheOneThatWasSaved() throws Exception {
        // not saved when this copy looked, saved by the other copy before this one's insert landed
        when(owned.mock(SignedInMvc.ME.id(), 3L, MOCK_ID))
            .thenReturn(Optional.empty())
            .thenReturn(Optional.of(saved(MOCK_ID, "2026-11-21T18:27:40Z", 14, 20)));
        when(mocks.record(eq(exam), eq(MOCK_ID), any()))
            .thenThrow(new DataIntegrityViolationException("duplicate key value violates unique constraint"));

        mvc.perform(put(URL).contentType(MediaType.APPLICATION_JSON).content(BODY))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.id").value(MOCK_ID.toString()))
            .andExpect(jsonPath("$.correct").value(14));
    }

    @Test
    void anotherAccountsExamCannotTakeAMock() throws Exception {
        when(owned.exam(SignedInMvc.ME.id(), 3L)).thenThrow(new ResponseStatusException(HttpStatus.NOT_FOUND));

        mvc.perform(put(URL).contentType(MediaType.APPLICATION_JSON).content(BODY))
            .andExpect(status().isNotFound());
        verify(owned, never()).mock(any(), any(), any());
        verifyNoInteractions(mocks);
    }

    @Test
    void anIdSavedUnderAnotherExamOrAccountIsA404AndWritesNothing() throws Exception {
        when(owned.mock(SignedInMvc.ME.id(), 3L, MOCK_ID)).thenThrow(new ResponseStatusException(HttpStatus.NOT_FOUND));

        mvc.perform(put(URL).contentType(MediaType.APPLICATION_JSON).content(BODY))
            .andExpect(status().isNotFound())
            .andExpect(jsonPath("$.id").doesNotExist());
        verifyNoInteractions(mocks);
    }

    @Test
    void aMockThatBreaksARuleIsA400WithItsSentence() throws Exception {
        when(mocks.record(eq(exam), eq(MOCK_ID), any())).thenThrow(new ResponseStatusException(
            HttpStatus.BAD_REQUEST, "Every question in a mock exam comes from the exam's course."));

        mvc.perform(put(URL).contentType(MediaType.APPLICATION_JSON).content(BODY))
            .andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.error").value("Every question in a mock exam comes from the exam's course."));
    }

    @Test
    void fieldsLeftOutOfTheBodyReachTheRulesAsMissing() throws Exception {
        when(mocks.record(eq(exam), eq(MOCK_ID), any())).thenReturn(saved(MOCK_ID, "2026-11-21T18:27:40Z", 0, 1));

        mvc.perform(put(URL).contentType(MediaType.APPLICATION_JSON).content("{}"))
            .andExpect(status().isOk());

        ArgumentCaptor<MockRequest> sent = ArgumentCaptor.forClass(MockRequest.class);
        verify(mocks).record(eq(exam), eq(MOCK_ID), sent.capture());
        assertNull(sent.getValue().startedAt());
        assertNull(sent.getValue().minutes());
        assertNull(sent.getValue().answers());
    }

    @Test
    void anIdThatIsNotAUuidOrABodyThatIsNotJsonIsA400() throws Exception {
        mvc.perform(put("/api/exams/3/mocks/not-a-uuid").contentType(MediaType.APPLICATION_JSON).content(BODY))
            .andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.error").value("That request wasn't valid."));
        mvc.perform(put(URL).contentType(MediaType.APPLICATION_JSON).content("{\"minutes\":"))
            .andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.error").value("That request wasn't valid."));
        mvc.perform(put(URL).contentType(MediaType.APPLICATION_JSON))
            .andExpect(status().isBadRequest());
        verifyNoInteractions(mocks);
    }

    @Test
    void anExamsMocksAreListedInTheOrderTheServiceGivesThem() throws Exception {
        UUID older = UUID.fromString("11111111-1111-4111-8111-111111111111");
        when(mocks.list(3L)).thenReturn(List.of(
            saved(MOCK_ID, "2026-11-21T18:27:40Z", 14, 20), saved(older, "2026-11-20T19:02:11Z", 1, 8)));

        mvc.perform(get("/api/exams/3/mocks"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.length()").value(2))
            .andExpect(jsonPath("$[0].length()").value(8))
            .andExpect(jsonPath("$[0].id").value(MOCK_ID.toString()))
            .andExpect(jsonPath("$[0].examId").value(3))
            .andExpect(jsonPath("$[0].percent").value(70))
            .andExpect(jsonPath("$[1].id").value(older.toString()))
            .andExpect(jsonPath("$[1].finishedAt").value("2026-11-20T19:02:11Z"))
            .andExpect(jsonPath("$[1].correct").value(1))
            .andExpect(jsonPath("$[1].total").value(8))
            .andExpect(jsonPath("$[1].percent").value(13));
    }

    @Test
    void anExamWithNoMocksListsNone() throws Exception {
        when(mocks.list(3L)).thenReturn(List.of());

        mvc.perform(get("/api/exams/3/mocks"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.length()").value(0));
    }

    @Test
    void anotherAccountsExamsMocksCannotBeListed() throws Exception {
        when(owned.exam(SignedInMvc.ME.id(), 3L)).thenThrow(new ResponseStatusException(HttpStatus.NOT_FOUND));

        mvc.perform(get("/api/exams/3/mocks")).andExpect(status().isNotFound());
        verifyNoInteractions(mocks);
    }
}
