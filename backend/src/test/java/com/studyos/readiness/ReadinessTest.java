package com.studyos.readiness;

import static org.assertj.core.api.Assertions.assertThat;

import com.studyos.domain.Verdict;
import com.studyos.readiness.Readiness.ExamReadiness;
import com.studyos.readiness.Readiness.ExamScope;
import com.studyos.readiness.Readiness.MockMark;
import com.studyos.readiness.Readiness.SavedMock;
import com.studyos.readiness.Readiness.Standing;
import com.studyos.readiness.Readiness.StudyAnswer;
import com.studyos.readiness.Readiness.Topic;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/** The readiness rule, with nothing but records in and records out. */
class ReadinessTest {
    static final LocalDate TODAY = LocalDate.of(2026, 11, 21);
    static final Instant NOON = Instant.parse("2026-11-20T12:00:00Z");
    static final long LECTURE = 7L;
    static final UUID MOCK_A = UUID.fromString("00000000-0000-0000-0000-00000000000a");
    static final UUID MOCK_B = UUID.fromString("00000000-0000-0000-0000-00000000000b");

    final List<ExamScope> exams = new ArrayList<>(List.of(new ExamScope(3L, TODAY.plusDays(10), Set.of(LECTURE))));
    final List<Topic> topics = new ArrayList<>();
    final List<StudyAnswer> study = new ArrayList<>();
    final List<MockMark> marks = new ArrayList<>();
    final List<SavedMock> mocks = new ArrayList<>();
    private long nextAttemptId = 1;

    private void topic(long conceptId) {
        topics.add(new Topic(conceptId, "topic " + conceptId, LECTURE, "lec07.pdf", "Processes", "12,13", true));
    }

    /* a study answer to the topic, `minutes` after noon */
    private void studied(long conceptId, int minutes, Verdict verdict) {
        study.add(new StudyAnswer(conceptId, nextAttemptId++, NOON.plusSeconds(60L * minutes), verdict));
    }

    /* an answer to the topic in a mock that finished `minutes` after noon */
    private void mocked(long conceptId, UUID mock, int minutes, int position, boolean correct) {
        marks.add(new MockMark(conceptId, mock, NOON.plusSeconds(60L * minutes), position, correct));
    }

    private List<ExamReadiness> all() {
        return Readiness.of(TODAY, exams, topics, study, marks, mocks);
    }

    private ExamReadiness only() {
        List<ExamReadiness> all = all();
        assertThat(all).hasSize(1);
        return all.get(0);
    }

    // ---- topics and standings -----------------------------------------------------------------------

    @Test
    void anExamWithNoTopicsIsZeroPercentReadyAndNamesNothing() {
        ExamReadiness r = only();

        assertThat(r.examId()).isEqualTo(3L);
        assertThat(r.percent()).isZero();
        assertThat(r.topics()).isZero();
        assertThat(List.of(r.secure(), r.shaky(), r.weak(), r.notStarted())).containsOnly(0);
        assertThat(r.weakest()).isEmpty();
        assertThat(r.mocks()).isZero();
        assertThat(r.lastMock()).isNull();
    }

    @Test
    void aTopicWithNoOutcomesIsNotStartedAndCountsForNothing() {
        topic(91);

        ExamReadiness r = only();

        assertThat(r.topics()).isEqualTo(1);
        assertThat(r.notStarted()).isEqualTo(1);
        assertThat(r.percent()).isZero();
        assertThat(r.weakest()).as("a topic not started is not one to work on again").isEmpty();
    }

    @Test
    void aWrongLastOutcomeIsWeakHoweverManyWereRightBefore() {
        topic(91);
        studied(91, 0, Verdict.CORRECT);
        studied(91, 1, Verdict.CORRECT);
        studied(91, 2, Verdict.INCORRECT);

        ExamReadiness r = only();

        assertThat(r.weak()).isEqualTo(1);
        assertThat(r.percent()).isZero();
        assertThat(r.weakest()).singleElement().satisfies(t -> {
            assertThat(t.standing()).isEqualTo(Standing.WEAK);
            assertThat(t.attempts()).isEqualTo(3);
            assertThat(t.correct()).isEqualTo(2);
        });
    }

    @Test
    void oneRightAtTheEndIsShakyAndCountsHalf() {
        topic(91);
        studied(91, 0, Verdict.INCORRECT);
        studied(91, 1, Verdict.CORRECT);

        ExamReadiness r = only();

        assertThat(r.shaky()).isEqualTo(1);
        assertThat(r.percent()).isEqualTo(50);
        assertThat(r.weakest()).singleElement().satisfies(t -> assertThat(t.standing()).isEqualTo(Standing.SHAKY));
    }

    @Test
    void twoRightAtTheEndIsSecureAndCountsWhole() {
        topic(91);
        studied(91, 0, Verdict.INCORRECT);
        studied(91, 1, Verdict.CORRECT);
        studied(91, 2, Verdict.CORRECT);

        ExamReadiness r = only();

        assertThat(r.secure()).isEqualTo(1);
        assertThat(r.percent()).isEqualTo(100);
        assertThat(r.weakest()).as("a secure topic is not one to work on").isEmpty();
    }

    @Test
    void aLongerRunIsStillSecure() {
        topic(91);
        for (int i = 0; i < 5; i++) studied(91, i, Verdict.CORRECT);

        assertThat(only().secure()).isEqualTo(1);
    }

    @Test
    void theAnswersAreReadInTimeOrderWhateverOrderTheyAreHandedIn() {
        topic(91);
        // handed in newest first: read as handed in, the run would end on the wrong answer
        studied(91, 2, Verdict.CORRECT);
        studied(91, 1, Verdict.CORRECT);
        studied(91, 0, Verdict.INCORRECT);

        assertThat(only().secure()).isEqualTo(1);
    }

    // ---- study answers and mock answers together -----------------------------------------------------

    @Test
    void aMockAnswerAfterStudyExtendsOrEndsTheRun() {
        topic(91);
        topic(92);
        studied(91, 0, Verdict.CORRECT);
        mocked(91, MOCK_A, 30, 0, true);
        studied(92, 0, Verdict.CORRECT);
        studied(92, 1, Verdict.CORRECT);
        mocked(92, MOCK_A, 30, 1, false);

        ExamReadiness r = only();

        assertThat(r.secure()).as("right in study, then right in the mock").isEqualTo(1);
        assertThat(r.weak()).as("secure in study, then wrong in the mock").isEqualTo(1);
        assertThat(r.weakest()).singleElement().satisfies(t -> {
            assertThat(t.conceptId()).isEqualTo(92L);
            assertThat(t.attempts()).as("the mock answer is an outcome like any other").isEqualTo(3);
            assertThat(t.correct()).isEqualTo(2);
        });
    }

    @Test
    void studyAfterAMockCountsAfterIt() {
        topic(91);
        topic(92);
        mocked(91, MOCK_A, 0, 0, false);
        studied(91, 10, Verdict.CORRECT);
        mocked(92, MOCK_A, 0, 1, true);
        studied(92, 10, Verdict.INCORRECT);

        ExamReadiness r = only();

        assertThat(r.shaky()).as("wrong in the mock, right since").isEqualTo(1);
        assertThat(r.weak()).as("right in the mock, wrong since").isEqualTo(1);
    }

    @Test
    void twoAnswersOnOneTopicInsideOneMockCountInTheOrderTheyWereAsked() {
        topic(91);
        topic(92);
        // both mocks' answers share one finish time, so only the position can order them; the later
        // position is handed in first to show it is the position that decides
        mocked(91, MOCK_A, 0, 4, true);
        mocked(91, MOCK_A, 0, 1, false);
        mocked(92, MOCK_B, 0, 4, false);
        mocked(92, MOCK_B, 0, 1, true);

        ExamReadiness r = only();

        assertThat(r.shaky()).as("wrong at position 1, right at position 4").isEqualTo(1);
        assertThat(r.weak()).as("right at position 1, wrong at position 4").isEqualTo(1);
        assertThat(r.weakest()).extracting(t -> t.conceptId()).containsExactly(92L, 91L);
    }

    @Test
    void twoRightAnswersInOneMockMakeATopicSecure() {
        topic(91);
        mocked(91, MOCK_A, 0, 0, true);
        mocked(91, MOCK_A, 0, 1, true);

        assertThat(only().secure()).isEqualTo(1);
    }

    @Test
    void aMockAnswerIsEvidenceWhicheverExamTheMockWasFor() {
        topic(91);
        // the mark names only its topic and its mock: nothing ties it to this exam
        mocks.add(new SavedMock(MOCK_A, 99L, NOON, 1, 1));
        mocked(91, MOCK_A, 0, 0, true);

        ExamReadiness r = only();

        assertThat(r.shaky()).isEqualTo(1);
        assertThat(r.mocks()).as("the mock was sat for another exam").isZero();
        assertThat(r.lastMock()).isNull();
    }

    @Test
    void pendingAttemptsAreIgnored() {
        topic(91);
        topic(92);
        studied(91, 0, Verdict.PENDING);
        studied(92, 0, Verdict.CORRECT);
        studied(92, 1, Verdict.CORRECT);
        // a PENDING answer after two right ones neither ends the run nor counts as an attempt
        studied(92, 2, Verdict.PENDING);

        ExamReadiness r = only();

        assertThat(r.notStarted()).as("only a PENDING answer: not started").isEqualTo(1);
        assertThat(r.secure()).isEqualTo(1);
        assertThat(r.percent()).isEqualTo(50);
    }

    @Test
    void aPendingAnswerIsNotCountedAmongATopicsAttempts() {
        topic(91);
        studied(91, 0, Verdict.INCORRECT);
        studied(91, 1, Verdict.PENDING);

        assertThat(only().weakest()).singleElement().satisfies(t -> {
            assertThat(t.attempts()).isEqualTo(1);
            assertThat(t.correct()).isZero();
        });
    }

    @Test
    void aConceptWhoseQuestionsAreAllRetiredIsNotATopic() {
        topic(91);
        topics.add(new Topic(92, "retired", LECTURE, "lec07.pdf", "Processes", "14", false));
        studied(91, 0, Verdict.CORRECT);
        studied(91, 1, Verdict.CORRECT);
        studied(92, 0, Verdict.INCORRECT);

        ExamReadiness r = only();

        assertThat(r.topics()).isEqualTo(1);
        assertThat(r.percent()).isEqualTo(100);
        assertThat(r.weak()).isZero();
        assertThat(r.weakest()).isEmpty();
    }

    @Test
    void anExamCoversOnlyTheTopicsOfTheLecturesItLists() {
        topic(91);
        topics.add(new Topic(92, "another lecture's", 8L, "lec08.pdf", null, "2", true));
        studied(92, 0, Verdict.INCORRECT);

        ExamReadiness r = only();

        assertThat(r.topics()).isEqualTo(1);
        assertThat(r.notStarted()).isEqualTo(1);
        assertThat(r.weak()).isZero();
    }

    // ---- which exams ----------------------------------------------------------------------------------

    @Test
    void anExamDatedTodayIsIncludedAndAPastOneIsNot() {
        exams.clear();
        exams.add(new ExamScope(1L, TODAY.minusDays(1), Set.of(LECTURE)));
        exams.add(new ExamScope(2L, TODAY, Set.of(LECTURE)));
        exams.add(new ExamScope(3L, TODAY.plusDays(1), Set.of(LECTURE)));

        assertThat(all()).extracting(ExamReadiness::examId).containsExactly(2L, 3L);
    }

    @Test
    void examsComeBackByDateAndThenById() {
        exams.clear();
        exams.add(new ExamScope(9L, TODAY.plusDays(20), Set.of()));
        exams.add(new ExamScope(8L, TODAY.plusDays(5), Set.of()));
        exams.add(new ExamScope(4L, TODAY.plusDays(5), Set.of()));

        assertThat(all()).extracting(ExamReadiness::examId).containsExactly(4L, 8L, 9L);
    }

    @Test
    void eachExamIsWorkedOutOverItsOwnLectures() {
        exams.clear();
        exams.add(new ExamScope(1L, TODAY.plusDays(3), Set.of(LECTURE)));
        exams.add(new ExamScope(2L, TODAY.plusDays(9), Set.of(LECTURE, 8L)));
        topic(91);
        topics.add(new Topic(92, "later lecture", 8L, "lec08.pdf", null, "2", true));
        studied(91, 0, Verdict.CORRECT);
        studied(91, 1, Verdict.CORRECT);

        List<ExamReadiness> all = all();

        assertThat(all.get(0).percent()).isEqualTo(100);
        assertThat(all.get(1).topics()).isEqualTo(2);
        assertThat(all.get(1).percent()).isEqualTo(50);
    }

    // ---- the weakest list ---------------------------------------------------------------------------

    @Test
    void theWeakestListPutsWeakBeforeShakyThenLowerAccuracyThenMoreAttemptsThenConceptId() {
        for (long id = 1; id <= 7; id++) topic(id);
        // 1: shaky, 1/2
        studied(1, 0, Verdict.INCORRECT);
        studied(1, 1, Verdict.CORRECT);
        // 2: weak, 1/2
        studied(2, 0, Verdict.CORRECT);
        studied(2, 1, Verdict.INCORRECT);
        // 3: weak, 0/1
        studied(3, 0, Verdict.INCORRECT);
        // 4: weak, 0/2: the same accuracy as 3 with more attempts
        studied(4, 0, Verdict.INCORRECT);
        studied(4, 1, Verdict.INCORRECT);
        // 5: weak, 0/1: tied with 3 on everything but the id
        studied(5, 0, Verdict.INCORRECT);
        // 6: secure, 7: not started: neither is listed
        studied(6, 0, Verdict.CORRECT);
        studied(6, 1, Verdict.CORRECT);

        ExamReadiness r = only();

        assertThat(r.weakest()).extracting(t -> t.conceptId()).containsExactly(4L, 3L, 5L, 2L, 1L);
        assertThat(r.weakest()).extracting(t -> t.standing())
            .containsExactly(Standing.WEAK, Standing.WEAK, Standing.WEAK, Standing.WEAK, Standing.SHAKY);
    }

    @Test
    void accuracyIsComparedAsAShareNotAsACount() {
        topic(1);
        topic(2);
        // 1: 2 of 3 right, 2: 1 of 2 right; both end wrong, and 1/2 is the lower share
        studied(1, 0, Verdict.CORRECT);
        studied(1, 1, Verdict.CORRECT);
        studied(1, 2, Verdict.INCORRECT);
        studied(2, 0, Verdict.CORRECT);
        studied(2, 1, Verdict.INCORRECT);

        assertThat(only().weakest()).extracting(t -> t.conceptId()).containsExactly(2L, 1L);
    }

    @Test
    void theWeakestListStopsAtFive() {
        for (long id = 1; id <= 8; id++) {
            topic(id);
            studied(id, 0, Verdict.INCORRECT);
        }

        ExamReadiness r = only();

        assertThat(r.weak()).isEqualTo(8);
        assertThat(r.weakest()).extracting(t -> t.conceptId()).containsExactly(1L, 2L, 3L, 4L, 5L);
    }

    @Test
    void aWeakTopicSaysWhereItCameFrom() {
        topic(91);
        studied(91, 0, Verdict.INCORRECT);

        assertThat(only().weakest()).singleElement().satisfies(t -> {
            assertThat(t.name()).isEqualTo("topic 91");
            assertThat(t.lectureId()).isEqualTo(LECTURE);
            assertThat(t.lecture()).isEqualTo("lec07.pdf");
            assertThat(t.lectureTitle()).isEqualTo("Processes");
            assertThat(t.sourcePages()).isEqualTo("12,13");
        });
    }

    // ---- the figure ---------------------------------------------------------------------------------

    private void secure(long conceptId) {
        topic(conceptId);
        studied(conceptId, 0, Verdict.CORRECT);
        studied(conceptId, 1, Verdict.CORRECT);
    }

    private void shaky(long conceptId) {
        topic(conceptId);
        studied(conceptId, 0, Verdict.CORRECT);
    }

    @Test
    void thePercentIsSecurePlusHalfTheShakyOverAllTopics() {
        // the design's own example: 22 secure and 10 shaky of 40 is 67.5, which rounds to 68
        long id = 1;
        for (int i = 0; i < 22; i++) secure(id++);
        for (int i = 0; i < 10; i++) shaky(id++);
        for (int i = 0; i < 5; i++) {
            topic(id);
            studied(id++, 0, Verdict.INCORRECT);
        }
        for (int i = 0; i < 3; i++) topic(id++);

        ExamReadiness r = only();

        assertThat(List.of(r.topics(), r.secure(), r.shaky(), r.weak(), r.notStarted()))
            .containsExactly(40, 22, 10, 5, 3);
        assertThat(r.percent()).isEqualTo(68);
    }

    @Test
    void aHalfRoundsUpAndLessThanAHalfRoundsDown() {
        // 1 shaky of 4 is 12.5
        shaky(1);
        topic(2);
        topic(3);
        topic(4);
        assertThat(only().percent()).isEqualTo(13);

        // 1 secure of 3 is 33.33, and 2 of 3 is 66.67
        topics.clear();
        study.clear();
        secure(1);
        topic(2);
        topic(3);
        assertThat(only().percent()).isEqualTo(33);
        studied(2, 0, Verdict.CORRECT);
        studied(2, 1, Verdict.CORRECT);
        assertThat(only().percent()).isEqualTo(67);
    }

    @Test
    void everyTopicSecureIsOneHundredPercent() {
        secure(1);
        secure(2);
        secure(3);

        assertThat(only().percent()).isEqualTo(100);
    }

    // ---- mocks --------------------------------------------------------------------------------------

    @Test
    void theLastMockIsTheOneThatFinishedLatestAndTheCountIsThisExamsOnly() {
        mocks.add(new SavedMock(MOCK_B, 3L, NOON.plusSeconds(3600), 14, 20));
        mocks.add(new SavedMock(MOCK_A, 3L, NOON, 3, 20));
        mocks.add(new SavedMock(UUID.fromString("00000000-0000-0000-0000-00000000000c"), 4L,
            NOON.plusSeconds(7200), 20, 20));

        ExamReadiness r = only();

        assertThat(r.mocks()).isEqualTo(2);
        assertThat(r.lastMock().id()).isEqualTo(MOCK_B);
        assertThat(r.lastMock().finishedAt()).isEqualTo(NOON.plusSeconds(3600));
        assertThat(r.lastMock().correct()).isEqualTo(14);
        assertThat(r.lastMock().total()).isEqualTo(20);
        assertThat(r.lastMock().percent()).isEqualTo(70);
    }

    @Test
    void theLastMocksPercentRoundsAHalfUp() {
        mocks.add(new SavedMock(MOCK_A, 3L, NOON, 1, 8));

        assertThat(only().lastMock().percent()).as("1 of 8 is 12.5").isEqualTo(13);
    }

    @Test
    void theSameFactsGiveTheSameAnswerAndAreLeftAsTheyWere() {
        topic(91);
        studied(91, 1, Verdict.CORRECT);
        studied(91, 0, Verdict.INCORRECT);
        List<StudyAnswer> before = List.copyOf(study);

        assertThat(all()).isEqualTo(all());
        assertThat(study).as("the calculation sorts a copy, not the list it was given").isEqualTo(before);
    }
}
