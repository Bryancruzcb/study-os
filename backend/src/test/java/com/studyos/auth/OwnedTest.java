package com.studyos.auth;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

import com.studyos.ReplaySafe;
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
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

/** The two lookups by an id a browser chose: found, new, or held by someone else. */
class OwnedTest {
    static final Long ME = 7L;
    static final Long SOMEONE_ELSE = 8L;
    static final Long EXAM = 3L;
    static final UUID ID = UUID.fromString("7b0c2a1e-5d0f-4f7e-9a51-2f6f3d1c8e11");

    /* a row as the one read returns it: the row, and whose it is */
    record HeldAttempt(Attempt getAttempt, Long getOwnerId) implements AttemptRepo.Held {}
    record HeldMock(MockExam getMock, Long getExamId, Long getOwnerId) implements MockExamRepo.Held {}

    AttemptRepo attempts = mock(AttemptRepo.class);
    MockExamRepo mockExams = mock(MockExamRepo.class);
    Owned owned = new Owned(mock(CourseRepo.class), mock(QuestionRepo.class), attempts, mock(ExamRepo.class),
        mock(MaterialRepo.class), mockExams);

    private static void assertNotFound(Runnable lookup) {
        ResponseStatusException refused = assertThrows(ResponseStatusException.class, lookup::run);
        assertEquals(HttpStatus.NOT_FOUND, refused.getStatusCode());
    }

    private static <T> T refusedAsASecondCopy() {
        throw new DataIntegrityViolationException("duplicate key value violates unique constraint");
    }

    // ---- an answer's id -----------------------------------------------------------------------------

    @Test
    void anAnswerThisAccountSavedUnderTheIdComesBack() {
        Attempt mine = new Attempt();
        when(attempts.findHeldByClientId(ID)).thenReturn(Optional.of(new HeldAttempt(mine, ME)));

        assertSame(mine, owned.attemptByClientId(ME, ID).orElseThrow());
    }

    @Test
    void anIdNobodyHasUsedIsNew() {
        when(attempts.findHeldByClientId(ID)).thenReturn(Optional.empty());

        assertTrue(owned.attemptByClientId(ME, ID).isEmpty());
    }

    @Test
    void anIdAnotherAccountsAnswerHoldsIsA404AndThatAnswerNeverComesBack() {
        when(attempts.findHeldByClientId(ID)).thenReturn(Optional.of(new HeldAttempt(new Attempt(), SOMEONE_ELSE)));

        assertNotFound(() -> owned.attemptByClientId(ME, ID));
    }

    @Test
    void anAnswerInACourseNobodyOwnsIsNotThisAccounts() {
        when(attempts.findHeldByClientId(ID)).thenReturn(Optional.of(new HeldAttempt(new Attempt(), null)));

        assertNotFound(() -> owned.attemptByClientId(ME, ID));
    }

    @Test
    void whoseAnAnswersIdIsGetsDecidedFromOneRead() {
        // Two reads with a commit between them can disagree, and that is how a saved answer came to be
        // answered 404. Found, new or someone else's, the repository is asked once and nothing else.
        when(attempts.findHeldByClientId(ID)).thenReturn(
            Optional.of(new HeldAttempt(new Attempt(), ME)),
            Optional.empty(),
            Optional.of(new HeldAttempt(new Attempt(), SOMEONE_ELSE)));

        owned.attemptByClientId(ME, ID);
        owned.attemptByClientId(ME, ID);
        assertNotFound(() -> owned.attemptByClientId(ME, ID));

        verify(attempts, times(3)).findHeldByClientId(ID);
        verifyNoMoreInteractions(attempts);
    }

    @Test
    void aSecondCopyOfTheAccountsOwnAnswerThatLostTheRaceGetsTheSavedOneNotA404() {
        Attempt mine = new Attempt();
        // the copy that won had not committed when this one looked, and had by the time the index refused it
        when(attempts.findHeldByClientId(ID)).thenReturn(Optional.empty(), Optional.of(new HeldAttempt(mine, ME)));

        Attempt result = ReplaySafe.once(() -> owned.attemptByClientId(ME, ID), OwnedTest::refusedAsASecondCopy);

        assertSame(mine, result);
    }

    // ---- a mock's id --------------------------------------------------------------------------------

    @Test
    void aMockSavedUnderTheIdForThisExamOfThisAccountComesBack() {
        MockExam mine = new MockExam();
        when(mockExams.findHeldById(ID)).thenReturn(Optional.of(new HeldMock(mine, EXAM, ME)));

        assertSame(mine, owned.mock(ME, EXAM, ID).orElseThrow());
    }

    @Test
    void aMockIdNobodyHasUsedIsNew() {
        when(mockExams.findHeldById(ID)).thenReturn(Optional.empty());

        assertTrue(owned.mock(ME, EXAM, ID).isEmpty());
    }

    @Test
    void aMockIdSavedUnderAnotherExamOrAnotherAccountIsA404() {
        // the account's own other exam
        when(mockExams.findHeldById(ID)).thenReturn(Optional.of(new HeldMock(new MockExam(), 4L, ME)));
        assertNotFound(() -> owned.mock(ME, EXAM, ID));

        // anyone else's exam, even one with the same number
        when(mockExams.findHeldById(ID)).thenReturn(Optional.of(new HeldMock(new MockExam(), EXAM, SOMEONE_ELSE)));
        assertNotFound(() -> owned.mock(ME, EXAM, ID));

        when(mockExams.findHeldById(ID)).thenReturn(Optional.of(new HeldMock(new MockExam(), EXAM, null)));
        assertNotFound(() -> owned.mock(ME, EXAM, ID));
    }

    @Test
    void whoseAMocksIdIsGetsDecidedFromOneRead() {
        when(mockExams.findHeldById(ID)).thenReturn(
            Optional.of(new HeldMock(new MockExam(), EXAM, ME)),
            Optional.empty(),
            Optional.of(new HeldMock(new MockExam(), EXAM, SOMEONE_ELSE)));

        owned.mock(ME, EXAM, ID);
        owned.mock(ME, EXAM, ID);
        assertNotFound(() -> owned.mock(ME, EXAM, ID));

        verify(mockExams, times(3)).findHeldById(ID);
        verifyNoMoreInteractions(mockExams);
    }

    @Test
    void aSecondCopyOfTheAccountsOwnMockThatLostTheRaceGetsTheSavedOneNotA404() {
        MockExam mine = new MockExam();
        when(mockExams.findHeldById(ID)).thenReturn(Optional.empty(), Optional.of(new HeldMock(mine, EXAM, ME)));

        MockExam result = ReplaySafe.once(() -> owned.mock(ME, EXAM, ID), OwnedTest::refusedAsASecondCopy);

        assertSame(mine, result);
    }
}
