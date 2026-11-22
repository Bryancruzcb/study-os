package com.studyos.auth;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

import com.studyos.domain.Attempt;
import com.studyos.domain.MockExam;
import com.studyos.repo.AttemptRepo;
import com.studyos.repo.CourseRepo;
import com.studyos.repo.ExamRepo;
import com.studyos.repo.MaterialRepo;
import com.studyos.repo.MockExamRepo;
import com.studyos.repo.QuestionRepo;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

/** The two lookups by an id a browser chose: found, new, or held by someone else. */
class OwnedTest {
    static final Long ME = 7L;
    static final UUID ID = UUID.fromString("7b0c2a1e-5d0f-4f7e-9a51-2f6f3d1c8e11");

    AttemptRepo attempts = mock(AttemptRepo.class);
    MockExamRepo mockExams = mock(MockExamRepo.class);
    Owned owned = new Owned(mock(CourseRepo.class), mock(QuestionRepo.class), attempts, mock(ExamRepo.class),
        mock(MaterialRepo.class), mockExams);

    private static void assertNotFound(Runnable lookup) {
        ResponseStatusException refused = assertThrows(ResponseStatusException.class, lookup::run);
        assertEquals(HttpStatus.NOT_FOUND, refused.getStatusCode());
    }

    @Test
    void anAnswerThisAccountSavedUnderTheIdComesBack() {
        Attempt mine = new Attempt();
        when(attempts.findByClientIdAndQuestionConceptCourseOwnerId(ID, ME)).thenReturn(Optional.of(mine));

        assertSame(mine, owned.attemptByClientId(ME, ID).orElseThrow());
        verify(attempts, never()).existsByClientId(any());
    }

    @Test
    void anIdNobodyHasUsedIsNew() {
        when(attempts.findByClientIdAndQuestionConceptCourseOwnerId(ID, ME)).thenReturn(Optional.empty());
        when(attempts.existsByClientId(ID)).thenReturn(false);

        assertTrue(owned.attemptByClientId(ME, ID).isEmpty());
    }

    @Test
    void anIdAnotherAccountsAnswerHoldsIsA404AndThatAnswerNeverComesBack() {
        when(attempts.findByClientIdAndQuestionConceptCourseOwnerId(ID, ME)).thenReturn(Optional.empty());
        when(attempts.existsByClientId(ID)).thenReturn(true);

        assertNotFound(() -> owned.attemptByClientId(ME, ID));
        // the only reads are the one scoped to this account and a yes or no: no row of the other account is loaded
        verify(attempts).findByClientIdAndQuestionConceptCourseOwnerId(ID, ME);
        verify(attempts).existsByClientId(ID);
        verifyNoMoreInteractions(attempts);
    }

    @Test
    void aMockSavedUnderTheIdForThisExamOfThisAccountComesBack() {
        MockExam mine = new MockExam();
        when(mockExams.findByIdAndExamIdAndExamCourseOwnerId(ID, 3L, ME)).thenReturn(Optional.of(mine));

        assertSame(mine, owned.mock(ME, 3L, ID).orElseThrow());
        verify(mockExams, never()).existsById(any());
    }

    @Test
    void aMockIdNobodyHasUsedIsNew() {
        when(mockExams.findByIdAndExamIdAndExamCourseOwnerId(ID, 3L, ME)).thenReturn(Optional.empty());
        when(mockExams.existsById(ID)).thenReturn(false);

        assertTrue(owned.mock(ME, 3L, ID).isEmpty());
    }

    @Test
    void aMockIdSavedUnderAnotherExamOrAnotherAccountIsA404() {
        // the scoped read misses for both: the account's own other exam, and anyone else's exam
        when(mockExams.findByIdAndExamIdAndExamCourseOwnerId(ID, 3L, ME)).thenReturn(Optional.empty());
        when(mockExams.existsById(ID)).thenReturn(true);

        assertNotFound(() -> owned.mock(ME, 3L, ID));
        verify(mockExams).findByIdAndExamIdAndExamCourseOwnerId(ID, 3L, ME);
        verify(mockExams).existsById(ID);
        verifyNoMoreInteractions(mockExams);
    }
}
