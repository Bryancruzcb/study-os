package com.studyos.readiness;

import static org.hamcrest.Matchers.nullValue;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

import com.studyos.auth.Owned;
import com.studyos.auth.SignedInMvc;
import com.studyos.readiness.Readiness.ExamReadiness;
import com.studyos.readiness.Readiness.LastMock;
import com.studyos.readiness.Readiness.Standing;
import com.studyos.readiness.Readiness.TopicStanding;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.WebMvcTest;
import org.springframework.boot.test.mock.mockito.MockBean;
import org.springframework.context.annotation.Import;
import org.springframework.http.HttpStatus;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.web.server.ResponseStatusException;

@WebMvcTest(ReadinessController.class)
@Import(SignedInMvc.class)
class ReadinessControllerTest {
    static final UUID MOCK_ID = UUID.fromString("7b0c2a1e-5d0f-4f7e-9a51-2f6f3d1c8e11");

    @Autowired MockMvc mvc;
    @MockBean ReadinessService readiness;
    @MockBean Owned owned;

    @Test
    void anotherAccountsCourseCannotBeRead() throws Exception {
        when(owned.course(SignedInMvc.ME.id(), 2L)).thenThrow(new ResponseStatusException(HttpStatus.NOT_FOUND));

        mvc.perform(get("/api/courses/2/readiness")).andExpect(status().isNotFound());
        verifyNoInteractions(readiness);
    }

    @Test
    void eachExamAheadComesBackInTheShapeThePageReads() throws Exception {
        TopicStanding weakest = new TopicStanding(91L, "fork() semantics", 7L, "lec07.pdf", "Processes", "12,13",
            Standing.WEAK, 4, 1);
        when(readiness.forCourse(2L)).thenReturn(List.of(
            new ExamReadiness(3L, 68, 40, 22, 10, 5, 3, List.of(weakest), 2,
                new LastMock(MOCK_ID, Instant.parse("2026-11-20T19:02:11Z"), 14, 20, 70)),
            new ExamReadiness(4L, 0, 0, 0, 0, 0, 0, List.of(), 0, null)));

        mvc.perform(get("/api/courses/2/readiness"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.length()").value(2))
            .andExpect(jsonPath("$[0].length()").value(10))
            .andExpect(jsonPath("$[0].examId").value(3))
            .andExpect(jsonPath("$[0].percent").value(68))
            .andExpect(jsonPath("$[0].topics").value(40))
            .andExpect(jsonPath("$[0].secure").value(22))
            .andExpect(jsonPath("$[0].shaky").value(10))
            .andExpect(jsonPath("$[0].weak").value(5))
            .andExpect(jsonPath("$[0].notStarted").value(3))
            .andExpect(jsonPath("$[0].weakest.length()").value(1))
            .andExpect(jsonPath("$[0].weakest[0].length()").value(9))
            .andExpect(jsonPath("$[0].weakest[0].conceptId").value(91))
            .andExpect(jsonPath("$[0].weakest[0].name").value("fork() semantics"))
            .andExpect(jsonPath("$[0].weakest[0].lectureId").value(7))
            .andExpect(jsonPath("$[0].weakest[0].lecture").value("lec07.pdf"))
            .andExpect(jsonPath("$[0].weakest[0].lectureTitle").value("Processes"))
            .andExpect(jsonPath("$[0].weakest[0].sourcePages").value("12,13"))
            .andExpect(jsonPath("$[0].weakest[0].standing").value("WEAK"))
            .andExpect(jsonPath("$[0].weakest[0].attempts").value(4))
            .andExpect(jsonPath("$[0].weakest[0].correct").value(1))
            .andExpect(jsonPath("$[0].mocks").value(2))
            .andExpect(jsonPath("$[0].lastMock.length()").value(5))
            .andExpect(jsonPath("$[0].lastMock.id").value(MOCK_ID.toString()))
            .andExpect(jsonPath("$[0].lastMock.finishedAt").value("2026-11-20T19:02:11Z"))
            .andExpect(jsonPath("$[0].lastMock.correct").value(14))
            .andExpect(jsonPath("$[0].lastMock.total").value(20))
            .andExpect(jsonPath("$[0].lastMock.percent").value(70))
            // an exam nobody has sat a mock for still names the field, as null
            .andExpect(jsonPath("$[1].examId").value(4))
            .andExpect(jsonPath("$[1].weakest.length()").value(0))
            .andExpect(jsonPath("$[1].mocks").value(0))
            .andExpect(jsonPath("$[1].lastMock").value(nullValue()))
            .andExpect(jsonPath("$[1].length()").value(10));
    }

    @Test
    void aCourseWithNoExamAheadIsAnEmptyList() throws Exception {
        when(readiness.forCourse(2L)).thenReturn(List.of());

        mvc.perform(get("/api/courses/2/readiness"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.length()").value(0));
    }
}
