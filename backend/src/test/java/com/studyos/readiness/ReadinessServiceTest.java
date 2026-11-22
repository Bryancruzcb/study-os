package com.studyos.readiness;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

import com.studyos.domain.*;
import com.studyos.readiness.Readiness.ExamReadiness;
import com.studyos.readiness.Readiness.Standing;
import com.studyos.repo.*;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

class ReadinessServiceTest {
    static final LocalDate TODAY = LocalDate.of(2026, 11, 21);
    static final Instant NOON = Instant.parse("2026-11-20T12:00:00Z");
    static final UUID MOCK_ID = UUID.fromString("7b0c2a1e-5d0f-4f7e-9a51-2f6f3d1c8e11");

    ExamRepo examRepo = mock(ExamRepo.class);
    ConceptRepo conceptRepo = mock(ConceptRepo.class);
    QuestionRepo questionRepo = mock(QuestionRepo.class);
    AttemptRepo attemptRepo = mock(AttemptRepo.class);
    MockExamRepo mockExamRepo = mock(MockExamRepo.class);
    MockAnswerRepo mockAnswerRepo = mock(MockAnswerRepo.class);
    Clock clock = Clock.fixed(Instant.parse("2026-11-21T12:00:00Z"), ZoneOffset.UTC);
    ReadinessService service =
        new ReadinessService(examRepo, conceptRepo, questionRepo, attemptRepo, mockExamRepo, mockAnswerRepo, clock);

    Material lecture = new Material();
    Exam midterm = exam(3L, TODAY.plusDays(10));
    List<Concept> concepts = new ArrayList<>();
    List<Long> askable = new ArrayList<>();
    List<AttemptRepo.TopicAttempt> attempts = new ArrayList<>();
    List<MockAnswerRepo.TopicMockAnswer> marks = new ArrayList<>();
    List<MockExam> mocks = new ArrayList<>();
    private long nextAttemptId = 1;

    @BeforeEach
    void aCourseWithOneExamOnOneLecture() {
        lecture.id = 7L;
        lecture.filename = "lec07.pdf";
        lecture.title = "Processes";
        when(examRepo.findByCourseIdOrderByDateAscIdAsc(1L)).thenReturn(List.of(midterm));
        when(examRepo.findLectureLinksByCourseId(1L)).thenReturn(List.of(link(3L, 7L)));
        when(conceptRepo.findWithLectureByCourseId(1L)).thenReturn(concepts);
        when(questionRepo.findConceptIdsByCourseIdAndStatus(1L, QuestionStatus.ACTIVE)).thenReturn(askable);
        when(attemptRepo.findTopicAttemptsByCourseId(1L)).thenReturn(attempts);
        when(mockAnswerRepo.findTopicAnswersByCourseId(1L)).thenReturn(marks);
        when(mockExamRepo.findByExamCourseId(1L)).thenReturn(mocks);
    }

    private static Exam exam(long id, LocalDate date) {
        Exam exam = new Exam();
        exam.id = id;
        exam.name = "Exam " + id;
        exam.date = date;
        return exam;
    }

    private static ExamRepo.ExamLecture link(Long examId, Long lectureId) {
        return new ExamRepo.ExamLecture() {
            @Override public Long getExamId() { return examId; }
            @Override public Long getLectureId() { return lectureId; }
        };
    }

    /* a concept of the lecture; askable when a question of it is still ACTIVE */
    private void concept(long id, boolean canBeAsked) {
        Concept concept = new Concept();
        concept.id = id;
        concept.name = "topic " + id;
        concept.material = lecture;
        concept.sourcePages = "12,13";
        concepts.add(concept);
        if (canBeAsked) askable.add(id);
    }

    private void answered(Long conceptId, int minutesAfterNoon, Verdict verdict) {
        Long attemptId = nextAttemptId++;
        Instant at = NOON.plusSeconds(60L * minutesAfterNoon);
        attempts.add(new AttemptRepo.TopicAttempt() {
            @Override public Long getConceptId() { return conceptId; }
            @Override public Long getAttemptId() { return attemptId; }
            @Override public Instant getCreatedAt() { return at; }
            @Override public Verdict getVerdict() { return verdict; }
        });
    }

    private void mockAnswer(Long conceptId, Instant finishedAt, Integer position, Boolean correct) {
        marks.add(new MockAnswerRepo.TopicMockAnswer() {
            @Override public Long getConceptId() { return conceptId; }
            @Override public UUID getMockId() { return MOCK_ID; }
            @Override public Instant getFinishedAt() { return finishedAt; }
            @Override public Integer getPosition() { return position; }
            @Override public Boolean getCorrect() { return correct; }
        });
    }

    private void savedMock(Exam forExam, Instant finishedAt, int correct, int total) {
        MockExam mock = new MockExam();
        mock.id = MOCK_ID;
        mock.exam = forExam;
        mock.finishedAt = finishedAt;
        mock.correct = correct;
        mock.total = total;
        mocks.add(mock);
    }

    @Test
    void theFiguresComeFromTheStoredAnswersAndMocks() {
        concept(91, true);
        concept(92, true);
        concept(93, true);
        concept(94, false);
        answered(91L, 0, Verdict.CORRECT);
        answered(92L, 0, Verdict.CORRECT);
        answered(92L, 1, Verdict.INCORRECT);
        answered(93L, 0, Verdict.PENDING);
        answered(94L, 0, Verdict.INCORRECT);
        // the mock finished after every study answer, so its right answer makes 91 two in a row
        mockAnswer(91L, NOON.plusSeconds(3600), 0, true);
        savedMock(midterm, NOON.plusSeconds(3600), 1, 1);

        List<ExamReadiness> all = service.forCourse(1L);

        assertEquals(1, all.size());
        ExamReadiness r = all.get(0);
        assertEquals(3L, r.examId());
        assertEquals(3, r.topics(), "the concept with no question left to ask is not a topic");
        assertEquals(1, r.secure());
        assertEquals(0, r.shaky());
        assertEquals(1, r.weak());
        assertEquals(1, r.notStarted(), "a PENDING answer starts nothing");
        assertEquals(33, r.percent());
        assertEquals(1, r.weakest().size());
        assertEquals(92L, r.weakest().get(0).conceptId());
        assertEquals("topic 92", r.weakest().get(0).name());
        assertEquals(7L, r.weakest().get(0).lectureId());
        assertEquals("lec07.pdf", r.weakest().get(0).lecture());
        assertEquals("Processes", r.weakest().get(0).lectureTitle());
        assertEquals("12,13", r.weakest().get(0).sourcePages());
        assertEquals(Standing.WEAK, r.weakest().get(0).standing());
        assertEquals(2, r.weakest().get(0).attempts());
        assertEquals(1, r.weakest().get(0).correct());
        assertEquals(1, r.mocks());
        assertEquals(MOCK_ID, r.lastMock().id());
        assertEquals(100, r.lastMock().percent());
    }

    @Test
    void anExamListsOnlyItsOwnLecturesTopics() {
        Material another = new Material();
        another.id = 8L;
        concept(91, true);
        Concept elsewhere = new Concept();
        elsewhere.id = 95L;
        elsewhere.name = "another lecture's";
        elsewhere.material = another;
        concepts.add(elsewhere);
        askable.add(95L);

        assertEquals(1, service.forCourse(1L).get(0).topics());
    }

    @Test
    void anExamDatedTodayByTheServersClockIsStillAhead() {
        Exam today = exam(4L, TODAY);
        Exam yesterday = exam(5L, TODAY.minusDays(1));
        when(examRepo.findByCourseIdOrderByDateAscIdAsc(1L)).thenReturn(List.of(yesterday, today, midterm));

        assertEquals(List.of(4L, 3L), service.forCourse(1L).stream().map(ExamReadiness::examId).toList());
    }

    @Test
    void anExamWithNoLecturesListedHasNoTopics() {
        when(examRepo.findLectureLinksByCourseId(1L)).thenReturn(List.of());
        concept(91, true);

        ExamReadiness r = service.forCourse(1L).get(0);

        assertEquals(0, r.topics());
        assertEquals(0, r.percent());
    }

    @Test
    void withNoExamAheadNothingMoreIsRead() {
        when(examRepo.findByCourseIdOrderByDateAscIdAsc(1L)).thenReturn(List.of(exam(5L, TODAY.minusDays(1))));

        assertTrue(service.forCourse(1L).isEmpty());

        verify(examRepo).findByCourseIdOrderByDateAscIdAsc(1L);
        verifyNoMoreInteractions(examRepo);
        verifyNoInteractions(conceptRepo, questionRepo, attemptRepo, mockExamRepo, mockAnswerRepo);
    }

    @Test
    void aCourseWithNoExamsIsAnEmptyList() {
        when(examRepo.findByCourseIdOrderByDateAscIdAsc(1L)).thenReturn(List.of());

        assertTrue(service.forCourse(1L).isEmpty());
    }

    @Test
    void theReadsAreTheSameSevenHoweverManyTopicsTheCourseHasAndNothingIsWritten() {
        for (long id = 100; id < 400; id++) {
            concept(id, true);
            answered(id, 0, Verdict.CORRECT);
        }

        assertEquals(300, service.forCourse(1L).get(0).topics());

        verify(examRepo, times(1)).findByCourseIdOrderByDateAscIdAsc(1L);
        verify(examRepo, times(1)).findLectureLinksByCourseId(1L);
        verify(conceptRepo, times(1)).findWithLectureByCourseId(1L);
        verify(questionRepo, times(1)).findConceptIdsByCourseIdAndStatus(1L, QuestionStatus.ACTIVE);
        verify(attemptRepo, times(1)).findTopicAttemptsByCourseId(1L);
        verify(mockAnswerRepo, times(1)).findTopicAnswersByCourseId(1L);
        verify(mockExamRepo, times(1)).findByExamCourseId(1L);
        // no read per topic, and no save: the figure is read-only
        verifyNoMoreInteractions(examRepo, conceptRepo, questionRepo, attemptRepo, mockExamRepo, mockAnswerRepo);
    }
}
