package com.studyos.study;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;

import com.studyos.ai.AiException;
import com.studyos.ai.FakeAiClient;
import com.studyos.ai.GradePayload;
import com.studyos.domain.*;
import com.studyos.exam.ExamPlanner;
import com.studyos.repo.*;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

class StudyServiceTest {
    QuestionRepo questionRepo = mock(QuestionRepo.class);
    AttemptRepo attemptRepo = mock(AttemptRepo.class);
    ReviewStateRepo reviewStateRepo = mock(ReviewStateRepo.class);
    Clock clock = Clock.fixed(Instant.parse("2026-09-01T12:00:00Z"), ZoneOffset.UTC);
    FakeAiClient ai = new FakeAiClient();
    ExamPlanner examPlanner = mock(ExamPlanner.class);
    StudyService service;

    Concept concept = new Concept();
    ReviewState rs;
    Question mc = new Question();
    Question sa = new Question();

    @BeforeEach
    void setUp() {
        concept.id = 5L;
        rs = ReviewState.initial(concept, LocalDate.of(2026, 9, 1));
        mc.id = 9L;
        mc.concept = concept;
        mc.type = QuestionType.MC;
        mc.correctIndex = 2;
        sa.id = 13L;
        sa.concept = concept;
        sa.type = QuestionType.SHORT_ANSWER;
        sa.prompt = "Describe the TCP three-way handshake.";
        sa.modelAnswer = "SYN, then SYN-ACK, then ACK";
        sa.rubric = "- names all three segments\n- correct order";
        when(reviewStateRepo.findByConceptCourseIdAndDueDateLessThanEqualOrderByDueDateAsc(eq(1L), any()))
            .thenReturn(List.of(rs));
        when(reviewStateRepo.findByConceptId(5L)).thenReturn(Optional.of(rs));
        candidates(candidate(9L, 5L, null));
        when(questionRepo.findById(9L)).thenReturn(Optional.of(mc));
        when(questionRepo.findById(13L)).thenReturn(Optional.of(sa));
        when(attemptRepo.save(any())).thenAnswer(inv -> inv.getArgument(0));
        when(reviewStateRepo.save(any())).thenAnswer(inv -> inv.getArgument(0));
        // with no exam the queue is asked in due-date order, which is what these tests pin
        when(examPlanner.askingOrder(anyLong(), anyList())).thenAnswer(inv -> inv.getArgument(1));
        service = new StudyService(questionRepo, attemptRepo, reviewStateRepo, clock, new GradingService(ai), examPlanner);
    }

    /* a question a due topic could be asked with, as the one candidate read hands it over */
    private static QuestionRepo.DueCandidate candidate(Long questionId, Long conceptId, Instant lastAttemptAt) {
        return new QuestionRepo.DueCandidate() {
            @Override public Long getQuestionId() { return questionId; }
            @Override public Long getConceptId() { return conceptId; }
            @Override public Instant getLastAttemptAt() { return lastAttemptAt; }
        };
    }

    private void candidates(QuestionRepo.DueCandidate... rows) {
        when(questionRepo.findDueCandidates(eq(1L), eq(LocalDate.of(2026, 9, 1)), eq(QuestionStatus.ACTIVE)))
            .thenReturn(List.of(rows));
    }

    private Question question(long id, Concept of) {
        Question q = new Question();
        q.id = id;
        q.concept = of;
        q.type = QuestionType.MC;
        when(questionRepo.findById(id)).thenReturn(Optional.of(q));
        return q;
    }

    @Test
    void nextReturnsQuestionForDueConcept() {
        assertEquals(mc, service.next(1L).orElseThrow());
    }

    @Test
    void nextEmptyWhenNothingDue() {
        when(reviewStateRepo.findByConceptCourseIdAndDueDateLessThanEqualOrderByDueDateAsc(eq(1L), any()))
            .thenReturn(List.of());
        assertTrue(service.next(1L).isEmpty());
    }

    @Test
    void nextPrefersLeastRecentlyAttemptedQuestion() {
        Question a = question(10L, concept);
        question(11L, concept);
        // b listed first so list order cannot mask the comparator
        candidates(candidate(11L, 5L, Instant.parse("2026-08-31T10:00:00Z")),
            candidate(10L, 5L, Instant.parse("2026-08-30T10:00:00Z")));
        assertEquals(a, service.next(1L).orElseThrow());
    }

    @Test
    void nextPrefersAQuestionNeverAnsweredToOneThatWas() {
        question(10L, concept);
        Question never = question(11L, concept);
        candidates(candidate(10L, 5L, Instant.parse("2020-01-01T00:00:00Z")), candidate(11L, 5L, null));
        assertEquals(never, service.next(1L).orElseThrow());
    }

    @Test
    void nextSkipsDueConceptWithNoActiveQuestions() {
        Concept concept6 = new Concept();
        concept6.id = 6L;
        ReviewState rsEarlier = ReviewState.initial(concept, LocalDate.of(2026, 8, 30));
        ReviewState rsLater = ReviewState.initial(concept6, LocalDate.of(2026, 9, 1));
        Question q6 = question(12L, concept6);
        when(reviewStateRepo.findByConceptCourseIdAndDueDateLessThanEqualOrderByDueDateAsc(eq(1L), any()))
            .thenReturn(List.of(rsEarlier, rsLater));
        // concept 5 has no question left to ask, so the read has a candidate for concept 6 only
        candidates(candidate(12L, 6L, null));
        assertEquals(q6, service.next(1L).orElseThrow());
    }

    @Test
    void correctMcAnswerAppliesScheduleWithSnapshot() {
        Attempt a = service.answerMc(9L, 2, null);
        assertEquals(Verdict.CORRECT, a.verdict);
        assertNull(a.graderVerdict);           // no grader sees an MC question
        assertEquals(1.0, a.score, 1e-9);
        assertEquals(1, a.prevInterval);       // snapshot of pre-update state
        assertEquals(2.5, a.prevEase, 1e-9);
        assertEquals(3, rs.intervalDays);      // schedule applied
        assertEquals(1, rs.streak);
    }

    @Test
    void wrongMcAnswerResetsSchedule() {
        Attempt a = service.answerMc(9L, 0, null);
        assertEquals(Verdict.INCORRECT, a.verdict);
        assertEquals(0.0, a.score, 1e-9);
        assertEquals(1, rs.intervalDays);
        assertEquals(2.3, rs.ease, 1e-9);
    }

    @Test
    void gradedShortAnswerAppliesScheduleWithSnapshot() {
        ai.nextGrade = new GradePayload(true, 0.9, "Good: all three segments named.");
        Attempt a = service.answerShort(13L, "SYN, SYN-ACK, ACK", null);
        assertEquals(sa, a.question);
        assertEquals("SYN, SYN-ACK, ACK", a.givenAnswer);
        assertEquals(Verdict.CORRECT, a.verdict);
        assertEquals(0.9, a.score, 1e-9);
        assertEquals("Good: all three segments named.", a.feedback);
        assertEquals(Verdict.CORRECT, a.graderVerdict);
        assertNotNull(a.graderRaw);
        assertEquals(Instant.parse("2026-09-01T12:00:00Z"), a.createdAt);
        assertEquals(1, a.prevInterval);       // snapshot of pre-update state
        assertEquals(2.5, a.prevEase, 1e-9);
        assertEquals(3, rs.intervalDays);      // schedule applied
        assertEquals(1, rs.streak);
        verify(attemptRepo).save(a);
    }

    @Test
    void pendingShortAnswerLeavesScheduleUntouched() {
        ai.nextError = new AiException("api down");
        Attempt a = service.answerShort(13L, "SYN, SYN-ACK, ACK", null);
        assertEquals(Verdict.PENDING, a.verdict);
        assertEquals(Verdict.PENDING, a.graderVerdict); // recorded: the grader never judged it
        assertEquals("SYN, SYN-ACK, ACK", a.givenAnswer);
        assertNull(a.score);
        assertNull(a.feedback);
        assertNull(a.graderRaw);
        assertNull(a.prevInterval);            // no snapshot while PENDING
        assertNull(a.prevEase);
        assertNull(a.prevStreak);
        assertNull(a.prevDueDate);
        assertEquals(1, rs.intervalDays);      // schedule untouched
        assertEquals(2.5, rs.ease, 1e-9);
        assertEquals(0, rs.streak);
        assertEquals(LocalDate.of(2026, 9, 1), rs.dueDate);
        verify(reviewStateRepo, never()).save(any());
        verify(attemptRepo).save(a);
    }

    @Test
    void answerShortRejectsMcQuestion() {
        assertThrows(IllegalArgumentException.class, () -> service.answerShort(9L, "SYN, SYN-ACK, ACK", null));
        verify(attemptRepo, never()).save(any());
    }

    @Test
    void nextServesShortAnswerQuestions() {
        candidates(candidate(13L, 5L, null));
        assertEquals(sa, service.next(1L).orElseThrow());
    }

    @Test
    void nextReadsEveryCandidateInOneQueryHoweverManyThereAre() {
        Question a = question(10L, concept);
        question(11L, concept);
        question(12L, concept);
        candidates(candidate(12L, 5L, null), candidate(10L, 5L, null), candidate(11L, 5L, null));
        // none was ever answered, so the lowest id is asked
        assertEquals(a, service.next(1L).orElseThrow());
        verify(questionRepo, times(1)).findDueCandidates(any(), any(), any());
        verify(questionRepo, times(1)).findById(any());
        // the reads the queue used to make once a topic and once a question
        verify(questionRepo, never()).findByConceptIdAndStatus(any(), any());
        verify(attemptRepo, never()).findTopByQuestionIdOrderByCreatedAtDesc(any());
    }

    @Test
    void theQueueIsPlannedUpToTodayAndAskedInTheExamPlansOrder() {
        Concept other = new Concept();
        other.id = 6L;
        ReviewState first = ReviewState.initial(other, LocalDate.of(2026, 9, 1));
        Question otherQuestion = question(30L, other);
        candidates(candidate(9L, 5L, null), candidate(30L, 6L, null));
        when(examPlanner.askingOrder(eq(1L), anyList())).thenReturn(List.of(first, rs));
        assertEquals(otherQuestion, service.next(1L).orElseThrow());
        verify(examPlanner).ensureToday(1L);
    }

    @Test
    void aVerdictsNextReviewIsKeptBeforeAnyExamAhead() {
        service.answerMc(9L, 2, null);
        verify(examPlanner).keepBeforeExam(rs);
    }

    // ---- today's queue ------------------------------------------------------------------------------

    private ReviewState dueTopic(long conceptId) {
        Concept c = new Concept();
        c.id = conceptId;
        return ReviewState.initial(c, LocalDate.of(2026, 9, 1));
    }

    private void due(List<ReviewState> states) {
        when(reviewStateRepo.findByConceptCourseIdAndDueDateLessThanEqualOrderByDueDateAsc(eq(1L), any()))
            .thenReturn(states);
    }

    /* three due topics: 6 has two questions and the older-answered one is asked, 7 has nothing to ask,
       8 has one. The plan asks 8 before 6. */
    private List<ReviewState> threeTopicsInThePlansOrder() {
        ReviewState six = dueTopic(6L);
        ReviewState seven = dueTopic(7L);
        ReviewState eight = dueTopic(8L);
        due(List.of(six, seven, eight));
        when(examPlanner.askingOrder(eq(1L), anyList())).thenReturn(List.of(eight, seven, six));
        candidates(candidate(61L, 6L, Instant.parse("2026-08-31T10:00:00Z")),
            candidate(62L, 6L, Instant.parse("2026-08-30T10:00:00Z")), candidate(81L, 8L, null));
        // listed in id order, not asking order, as a database is free to return them
        List<Question> all = List.of(question(61L, six.concept), question(62L, six.concept),
            question(81L, eight.concept));
        when(questionRepo.findWithLectureByIdIn(any())).thenAnswer(inv -> {
            Collection<Long> ids = inv.getArgument(0);
            return all.stream().filter(q -> ids.contains(q.id)).toList();
        });
        return List.of(eight, seven, six);
    }

    @Test
    void theQueueHoldsOneQuestionForEachDueTopicInThePlansOrder() {
        threeTopicsInThePlansOrder();

        StudyService.Today today = service.queue(1L);

        assertEquals(LocalDate.of(2026, 9, 1), today.day());
        assertEquals(List.of(81L, 62L), today.questions().stream().map(q -> q.id).toList());
        verify(examPlanner).ensureToday(1L);
    }

    @Test
    void theQueueIsInTheOrderNextWouldAskTopicByTopic() {
        List<ReviewState> planned = threeTopicsInThePlansOrder();
        List<Long> queued = service.queue(1L).questions().stream().map(q -> q.id).toList();

        // answering a topic takes it off the due list; what next() then asks is the queue's next entry
        List<Long> asked = new ArrayList<>();
        for (int answered = 0; answered < planned.size(); answered++) {
            List<ReviewState> left = planned.subList(answered, planned.size());
            due(left);
            when(examPlanner.askingOrder(eq(1L), anyList())).thenReturn(left);
            Long next = service.next(1L).map(q -> q.id).orElse(null);
            if (next != null && !asked.contains(next)) asked.add(next);
        }

        assertEquals(asked, queued);
        assertEquals(queued.get(0), asked.get(0));
    }

    @Test
    void theQueueIsEmptyWhenNothingIsDue() {
        due(List.of());

        StudyService.Today today = service.queue(1L);

        assertEquals(LocalDate.of(2026, 9, 1), today.day());
        assertTrue(today.questions().isEmpty());
        verify(examPlanner).ensureToday(1L);
        verify(questionRepo, never()).findDueCandidates(any(), any(), any());
        verify(questionRepo, never()).findWithLectureByIdIn(any());
    }

    @Test
    void theQueueIsEmptyWhenNoDueTopicHasAQuestionLeft() {
        candidates();

        assertTrue(service.queue(1L).questions().isEmpty());
        verify(questionRepo, never()).findWithLectureByIdIn(any());
    }

    @Test
    void theQueueCostsTheSameReadsHoweverManyTopicsAreDue() {
        threeTopicsInThePlansOrder();

        service.queue(1L);

        verify(reviewStateRepo, times(1)).findByConceptCourseIdAndDueDateLessThanEqualOrderByDueDateAsc(any(), any());
        verify(questionRepo, times(1)).findDueCandidates(any(), any(), any());
        verify(questionRepo, times(1)).findWithLectureByIdIn(any());
        verify(questionRepo, never()).findById(any());
        verify(questionRepo, never()).findByConceptIdAndStatus(any(), any());
        verifyNoInteractions(attemptRepo);
    }

    @Test
    void aQuestionDeletedWhileTheQueueWasReadIsLeftOutOfIt() {
        threeTopicsInThePlansOrder();
        Question stillThere = question(62L, concept);
        doReturn(List.of(stillThere)).when(questionRepo).findWithLectureByIdIn(any());

        assertEquals(List.of(62L), service.queue(1L).questions().stream().map(q -> q.id).toList());
    }

    // ---- an answer the student marked, and the id a browser gives an answer ---------------------------

    @Test
    void aSelfMarkedRightAnswerIsRecordedWithNoGraderAndMovesTheSchedule() {
        // the grader would fail if it were asked
        ai.nextError = new AiException("the grader must not be called");

        Attempt a = service.answerSelfMarked(13L, "SYN, SYN-ACK, ACK", true, null);

        assertEquals(sa, a.question);
        assertEquals("SYN, SYN-ACK, ACK", a.givenAnswer);
        assertEquals(Verdict.CORRECT, a.verdict);
        assertEquals(1.0, a.score, 1e-9);
        assertNull(a.feedback);
        assertNull(a.graderVerdict);           // no grader judged it, so the agreement figure never counts it
        assertNull(a.graderRaw);
        assertFalse(a.overridden);
        assertEquals(Instant.parse("2026-09-01T12:00:00Z"), a.createdAt);
        assertEquals(1, a.prevInterval);       // snapshot of pre-update state
        assertEquals(2.5, a.prevEase, 1e-9);
        assertEquals(3, rs.intervalDays);      // schedule applied
        assertEquals(1, rs.streak);
        verify(examPlanner).keepBeforeExam(rs);
        verify(attemptRepo).save(a);
    }

    @Test
    void aSelfMarkedWrongAnswerScoresZeroAndResetsTheSchedule() {
        Attempt a = service.answerSelfMarked(13L, "SYN then ACK", false, null);

        assertEquals(Verdict.INCORRECT, a.verdict);
        assertEquals(0.0, a.score, 1e-9);
        assertNull(a.graderVerdict);
        assertNull(a.feedback);
        assertEquals(1, rs.intervalDays);
        assertEquals(2.3, rs.ease, 1e-9);
        assertEquals(0, rs.streak);
    }

    @Test
    void aSelfMarkIsNotAcceptedForAMultipleChoiceQuestion() {
        assertThrows(IllegalArgumentException.class, () -> service.answerSelfMarked(9L, "2", true, null));
        verify(attemptRepo, never()).save(any());
        verify(reviewStateRepo, never()).save(any());
    }

    @Test
    void theBrowsersIdIsStoredWithTheAttemptOnEveryKindOfAnswer() {
        UUID first = UUID.fromString("11111111-1111-4111-8111-111111111111");
        UUID second = UUID.fromString("22222222-2222-4222-8222-222222222222");
        UUID third = UUID.fromString("33333333-3333-4333-8333-333333333333");
        ai.nextGrade = new GradePayload(true, 0.9, "Good.");

        assertEquals(first, service.answerMc(9L, 2, first).clientId);
        assertEquals(second, service.answerShort(13L, "SYN, SYN-ACK, ACK", second).clientId);
        assertEquals(third, service.answerSelfMarked(13L, "SYN, SYN-ACK, ACK", true, third).clientId);
        assertNull(service.answerMc(9L, 2, null).clientId);
    }
}
