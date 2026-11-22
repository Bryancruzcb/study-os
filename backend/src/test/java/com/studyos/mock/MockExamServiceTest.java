package com.studyos.mock;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;

import com.studyos.domain.*;
import com.studyos.mock.MockExamService.MockRequest;
import com.studyos.mock.MockExamService.MockView;
import com.studyos.mock.MockScoring.Given;
import com.studyos.repo.MockAnswerRepo;
import com.studyos.repo.MockExamRepo;
import com.studyos.repo.QuestionRepo;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

class MockExamServiceTest {
    static final UUID MOCK_ID = UUID.fromString("7b0c2a1e-5d0f-4f7e-9a51-2f6f3d1c8e11");
    static final Instant NOW = Instant.parse("2026-11-21T19:00:00Z");
    static final Instant STARTED = Instant.parse("2026-11-21T18:00:00Z");
    static final Instant FINISHED = Instant.parse("2026-11-21T18:27:40Z");

    MockExamRepo mockExamRepo = mock(MockExamRepo.class);
    MockAnswerRepo mockAnswerRepo = mock(MockAnswerRepo.class);
    QuestionRepo questionRepo = mock(QuestionRepo.class);
    Clock clock = Clock.fixed(NOW, ZoneOffset.UTC);
    MockExamService service = new MockExamService(mockExamRepo, mockAnswerRepo, questionRepo, clock);

    Course course = new Course();
    Course anotherCourse = new Course();
    Exam exam = new Exam();
    List<Question> stored = new ArrayList<>();

    @BeforeEach
    void setUp() {
        course.id = 1L;
        anotherCourse.id = 2L;
        exam.id = 3L;
        exam.course = course;
        question(501L, course, QuestionType.MC, 2);
        question(502L, course, QuestionType.SHORT_ANSWER, null);
        question(503L, course, QuestionType.MC, 0);
        question(900L, anotherCourse, QuestionType.MC, 0);
        when(questionRepo.findWithLectureByIdIn(any())).thenAnswer(inv -> {
            Collection<Long> ids = inv.getArgument(0);
            return stored.stream().filter(q -> ids.contains(q.id)).toList();
        });
        when(mockExamRepo.saveAndFlush(any())).thenAnswer(inv -> inv.getArgument(0));
    }

    private void question(long id, Course of, QuestionType type, Integer correctIndex) {
        Question q = new Question();
        q.id = id;
        q.type = type;
        q.correctIndex = correctIndex;
        q.concept = new Concept();
        q.concept.course = of;
        stored.add(q);
    }

    private static MockRequest request(Given... answers) {
        return new MockRequest(STARTED, FINISHED, 30, List.of(answers));
    }

    @SuppressWarnings("unchecked")
    private List<MockAnswer> savedAnswers() {
        ArgumentCaptor<List<MockAnswer>> saved = ArgumentCaptor.forClass(List.class);
        verify(mockAnswerRepo).saveAll(saved.capture());
        return saved.getValue();
    }

    private void assertRefused(MockRequest request, String sentence) {
        ResponseStatusException refused =
            assertThrows(ResponseStatusException.class, () -> service.record(exam, MOCK_ID, request));
        assertEquals(HttpStatus.BAD_REQUEST, refused.getStatusCode());
        assertEquals(sentence, refused.getReason());
        verify(mockExamRepo, never()).saveAndFlush(any());
        verifyNoInteractions(mockAnswerRepo);
    }

    // ---- saving -------------------------------------------------------------------------------------

    @Test
    void aMockIsStoredUnderTheBrowsersIdWithItsScore() {
        MockExam mock = service.record(exam, MOCK_ID, request(
            new Given(501L, 2, null, null), new Given(502L, null, "SYN, SYN-ACK, ACK", true),
            new Given(503L, 1, null, null)));

        assertEquals(MOCK_ID, mock.id);
        assertSame(exam, mock.exam);
        assertEquals(STARTED, mock.startedAt);
        assertEquals(FINISHED, mock.finishedAt);
        assertEquals(30, mock.minutes);
        assertEquals(3, mock.total);
        assertEquals(2, mock.correct);
        assertEquals(NOW, mock.createdAt);
        assertTrue(mock.isNew(), "a mock built here is inserted, never merged over one already saved");
        verify(mockExamRepo).saveAndFlush(mock);
    }

    @Test
    void theAnswersAreStoredInExamOrderWithWhatWasGivenAndTheMark() {
        MockExam mock = service.record(exam, MOCK_ID, request(
            new Given(502L, null, "SYN then ACK", false), new Given(501L, 2, null, null)));

        List<MockAnswer> answers = savedAnswers();
        assertEquals(2, answers.size());
        MockAnswer written = answers.get(0);
        assertSame(mock, written.mockExam);
        assertEquals(502L, written.question.id);
        assertEquals(0, written.position);
        assertNull(written.picked);
        assertEquals("SYN then ACK", written.answerText);
        assertFalse(written.correct);
        MockAnswer picked = answers.get(1);
        assertEquals(501L, picked.question.id);
        assertEquals(1, picked.position);
        assertEquals(2, picked.picked);
        assertNull(picked.answerText);
        assertTrue(picked.correct);
    }

    @Test
    void multipleChoiceIsMarkedAgainstTheKeyWhateverTheBrowserClaimed() {
        MockExam mock = service.record(exam, MOCK_ID, request(
            new Given(501L, 1, null, true), new Given(503L, 0, null, false)));

        assertEquals(1, mock.correct);
        List<MockAnswer> answers = savedAnswers();
        assertFalse(answers.get(0).correct, "claimed right, picked the wrong option");
        assertTrue(answers.get(1).correct, "claimed wrong, picked the key");
    }

    @Test
    void unansweredQuestionsAndUnmarkedWrittenAnswersAreWrong() {
        MockExam mock = service.record(exam, MOCK_ID, request(
            new Given(501L, null, null, null), new Given(502L, null, "never marked", null),
            new Given(503L, null, null, true)));

        assertEquals(3, mock.total);
        assertEquals(0, mock.correct);
    }

    @Test
    void theQuestionsAreReadInOneQuery() {
        service.record(exam, MOCK_ID, request(
            new Given(501L, 2, null, null), new Given(502L, null, "a", true), new Given(503L, 0, null, null)));

        verify(questionRepo, times(1)).findWithLectureByIdIn(List.of(501L, 502L, 503L));
        verifyNoMoreInteractions(questionRepo);
    }

    // ---- the clock ----------------------------------------------------------------------------------

    @Test
    void aFinishLaterThanTheServersClockIsStoredAsTheServersClock() {
        MockExam mock = service.record(exam, MOCK_ID, new MockRequest(STARTED, NOW.plusSeconds(3600), 30,
            List.of(new Given(501L, 2, null, null))));

        assertEquals(NOW, mock.finishedAt);
        assertEquals(STARTED, mock.startedAt);
    }

    @Test
    void aBrowserWhoseClockRunsAheadNeverStoresAStartAfterTheFinish() {
        MockExam mock = service.record(exam, MOCK_ID, new MockRequest(NOW.plusSeconds(600), NOW.plusSeconds(3600), 30,
            List.of(new Given(501L, 2, null, null))));

        assertEquals(NOW, mock.finishedAt);
        assertEquals(NOW, mock.startedAt);
    }

    @Test
    void theTimesAreStoredToTheMicrosecondTheDatabaseKeeps() {
        Instant started = Instant.parse("2026-11-21T18:00:00.123456789Z");
        Instant finished = Instant.parse("2026-11-21T18:27:40.987654321Z");
        MockExamService onAFineClock = new MockExamService(mockExamRepo, mockAnswerRepo, questionRepo,
            Clock.fixed(Instant.parse("2026-11-21T19:00:00.000000999Z"), ZoneOffset.UTC));

        MockExam mock = onAFineClock.record(exam, MOCK_ID, new MockRequest(started, finished, 30,
            List.of(new Given(501L, 2, null, null))));

        assertEquals(Instant.parse("2026-11-21T18:00:00.123456Z"), mock.startedAt);
        assertEquals(Instant.parse("2026-11-21T18:27:40.987654Z"), mock.finishedAt);
        assertEquals(Instant.parse("2026-11-21T19:00:00Z"), mock.createdAt);
    }

    @Test
    void aFinishExactlyAtTheServersClockIsKept() {
        MockExam mock = service.record(exam, MOCK_ID, new MockRequest(STARTED, NOW, 30,
            List.of(new Given(501L, 2, null, null))));

        assertEquals(NOW, mock.finishedAt);
    }

    // ---- what is turned down --------------------------------------------------------------------------

    @Test
    void aQuestionFromAnotherCourseTurnsTheWholeMockDown() {
        assertRefused(request(new Given(501L, 2, null, null), new Given(900L, 0, null, null)),
            "Every question in a mock exam comes from the exam's course.");
    }

    @Test
    void aQuestionThatDoesNotExistIsTurnedDownTheSameWay() {
        assertRefused(request(new Given(501L, 2, null, null), new Given(77777L, 0, null, null)),
            "Every question in a mock exam comes from the exam's course.");
    }

    @Test
    void eachBrokenRuleIsA400ThatSaysWhichAndNothingIsSaved() {
        Given answer = new Given(501L, 2, null, null);
        assertRefused(new MockRequest(null, FINISHED, 30, List.of(answer)),
            "A mock exam needs the time it started and the time it finished.");
        assertRefused(new MockRequest(FINISHED, STARTED, 30, List.of(answer)),
            "A mock exam cannot finish before it starts.");
        assertRefused(new MockRequest(STARTED, FINISHED, 0, List.of(answer)),
            "A mock exam's time limit is 1 to 600 minutes.");
        assertRefused(new MockRequest(STARTED, FINISHED, 601, List.of(answer)),
            "A mock exam's time limit is 1 to 600 minutes.");
        assertRefused(new MockRequest(STARTED, FINISHED, 30, List.of()),
            "A mock exam has 1 to 200 answers.");
        assertRefused(new MockRequest(STARTED, FINISHED, 30, null),
            "A mock exam has 1 to 200 answers.");
        assertRefused(request(answer, new Given(null, 1, null, null)),
            "Every answer in a mock exam names its question.");
        assertRefused(request(answer, new Given(501L, 0, null, null)),
            "A mock exam asks each question once.");
        assertRefused(request(new Given(502L, null, "a".repeat(8001), true)),
            "A written answer is 8000 characters at most.");
        // the shape is checked before any question is read
        verifyNoInteractions(questionRepo);
    }

    @Test
    void aSecondCopyOfTheIdIsRefusedByTheDatabaseAndSavesNoAnswers() {
        when(mockExamRepo.saveAndFlush(any()))
            .thenThrow(new DataIntegrityViolationException("duplicate key value violates unique constraint"));

        assertThrows(DataIntegrityViolationException.class,
            () -> service.record(exam, MOCK_ID, request(new Given(501L, 2, null, null))));
        verifyNoInteractions(mockAnswerRepo);
    }

    // ---- listing ------------------------------------------------------------------------------------

    @Test
    void anExamsMocksAreListedNewestFirstAsTheQueryOrdersThem() {
        MockExam newer = new MockExam();
        MockExam older = new MockExam();
        when(mockExamRepo.findByExamIdOrderByFinishedAtDescCreatedAtDescIdDesc(3L)).thenReturn(List.of(newer, older));

        assertEquals(List.of(newer, older), service.list(3L));
    }

    @Test
    void theViewOfAMockCarriesItsExamAndAWholePercent() {
        MockExam mock = new MockExam();
        mock.id = MOCK_ID;
        mock.exam = exam;
        mock.startedAt = STARTED;
        mock.finishedAt = FINISHED;
        mock.minutes = 30;
        mock.total = 8;
        mock.correct = 1;

        assertEquals(new MockView(MOCK_ID, 3L, STARTED, FINISHED, 30, 8, 1, 13), MockView.from(mock));
    }
}
