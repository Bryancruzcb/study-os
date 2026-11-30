package com.studyos.mock;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.studyos.domain.QuestionType;
import com.studyos.mock.MockScoring.Given;
import com.studyos.mock.MockScoring.Key;
import com.studyos.mock.MockScoring.Marked;
import com.studyos.mock.MockScoring.Sheet;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.junit.jupiter.api.Test;

/** The mock exam's rules, with nothing but values in and values out. */
class MockScoringTest {
    static final Instant START = Instant.parse("2026-11-21T18:00:00Z");
    static final Instant FINISH = Instant.parse("2026-11-21T18:27:40Z");

    private static Given picked(long questionId, Integer option) {
        return new Given(questionId, option, null, null);
    }

    private static Given written(long questionId, String text, Boolean mark) {
        return new Given(questionId, null, text, mark);
    }

    private static List<Given> answers(int count) {
        List<Given> answers = new ArrayList<>();
        for (long id = 1; id <= count; id++) answers.add(picked(id, 0));
        return answers;
    }

    private static Optional<String> refusal(Instant startedAt, Instant finishedAt, Integer minutes, List<Given> answers) {
        return MockScoring.refusal(startedAt, finishedAt, minutes, answers);
    }

    // ---- what a mock must look like ---------------------------------------------------------------

    @Test
    void aSoundMockIsNotRefused() {
        assertThat(refusal(START, FINISH, 30, List.of(picked(501, 2), written(502, "an answer", true)))).isEmpty();
    }

    @Test
    void aMockNeedsBothItsTimes() {
        String sentence = "A mock exam needs the time it started and the time it finished.";
        assertThat(refusal(null, FINISH, 30, answers(1))).contains(sentence);
        assertThat(refusal(START, null, 30, answers(1))).contains(sentence);
    }

    @Test
    void aMockCannotFinishBeforeItStartsButMayFinishTheMomentItStarts() {
        assertThat(refusal(FINISH, START, 30, answers(1))).contains("A mock exam cannot finish before it starts.");
        assertThat(refusal(START, START.minusMillis(1), 30, answers(1))).isPresent();
        assertThat(refusal(START, START, 30, answers(1))).isEmpty();
    }

    @Test
    void aMockCannotHaveStartedBeforeBrowsersCountTime() {
        String sentence = "A mock exam's times cannot be before 1970.";
        Instant longAgo = Instant.parse("-100000-01-01T00:00:00Z");
        assertThat(refusal(longAgo, FINISH, 30, answers(1))).contains(sentence);
        assertThat(refusal(longAgo, longAgo.plusSeconds(1200), 30, answers(1))).contains(sentence);
        assertThat(refusal(Instant.EPOCH.minusMillis(1), FINISH, 30, answers(1))).contains(sentence);
        assertThat(refusal(Instant.MIN, FINISH, 30, answers(1))).contains(sentence);
        // a device whose clock was never set counts from 1970, and its mock is still saved
        assertThat(refusal(Instant.EPOCH, Instant.EPOCH.plusSeconds(1200), 30, answers(1))).isEmpty();
    }

    @Test
    void theTimeLimitIsOneToSixHundredMinutes() {
        String sentence = "A mock exam's time limit is 1 to 600 minutes.";
        assertThat(refusal(START, FINISH, null, answers(1))).contains(sentence);
        assertThat(refusal(START, FINISH, 0, answers(1))).contains(sentence);
        assertThat(refusal(START, FINISH, -5, answers(1))).contains(sentence);
        assertThat(refusal(START, FINISH, 601, answers(1))).contains(sentence);
        assertThat(refusal(START, FINISH, 1, answers(1))).isEmpty();
        assertThat(refusal(START, FINISH, 600, answers(1))).isEmpty();
    }

    @Test
    void aMockHasOneToTwoHundredAnswers() {
        String sentence = "A mock exam has 1 to 200 answers.";
        assertThat(refusal(START, FINISH, 30, null)).contains(sentence);
        assertThat(refusal(START, FINISH, 30, List.of())).contains(sentence);
        assertThat(refusal(START, FINISH, 30, answers(201))).contains(sentence);
        assertThat(refusal(START, FINISH, 30, answers(1))).isEmpty();
        assertThat(refusal(START, FINISH, 30, answers(200))).isEmpty();
    }

    @Test
    void everyAnswerNamesItsQuestion() {
        String sentence = "Every answer in a mock exam names its question.";
        assertThat(refusal(START, FINISH, 30, List.of(new Given(null, 1, null, null)))).contains(sentence);
        assertThat(refusal(START, FINISH, 30, Arrays.asList(picked(501, 1), null))).contains(sentence);
    }

    @Test
    void noQuestionIsAskedTwice() {
        assertThat(refusal(START, FINISH, 30, List.of(picked(501, 1), picked(502, 0), picked(501, 2))))
            .contains("A mock exam asks each question once.");
    }

    @Test
    void aWrittenAnswerIsEightThousandCharactersAtMost() {
        assertThat(refusal(START, FINISH, 30, List.of(written(502, "a".repeat(8001), true))))
            .contains("A written answer is 8000 characters at most.");
        assertThat(refusal(START, FINISH, 30, List.of(written(502, "a".repeat(8000), true)))).isEmpty();
        assertThat(refusal(START, FINISH, 30, List.of(written(502, null, null)))).isEmpty();
    }

    @Test
    void aWrittenAnswerCannotHoldTheOneCharacterTheDatabaseRefuses() {
        assertThat(refusal(START, FINISH, 30, List.of(picked(501, 1), written(502, "a\u0000b", true))))
            .contains("A written answer cannot contain a null character.");
    }

    // ---- marking ----------------------------------------------------------------------------------

    static final Map<Long, Key> KEYS = Map.of(
        501L, new Key(QuestionType.MC, 2),
        502L, new Key(QuestionType.SHORT_ANSWER, null),
        503L, new Key(QuestionType.MC, 0),
        504L, new Key(QuestionType.SHORT_ANSWER, null));

    private static boolean right(Given answer) {
        return MockScoring.mark(List.of(answer), KEYS).answers().get(0).correct();
    }

    @Test
    void multipleChoiceIsRightOnlyWhenTheOptionPickedIsTheKey() {
        assertThat(right(picked(501, 2))).isTrue();
        assertThat(right(picked(501, 1))).isFalse();
        assertThat(right(picked(503, 0))).as("option 0 is an option, not a missing answer").isTrue();
    }

    @Test
    void anUnansweredMultipleChoiceQuestionIsWrong() {
        assertThat(right(picked(501, null))).isFalse();
    }

    @Test
    void theBrowsersOwnFlagIsIgnoredOnMultipleChoice() {
        assertThat(right(new Given(501L, 1, null, true))).as("claimed right, picked wrong").isFalse();
        assertThat(right(new Given(501L, null, null, true))).as("claimed right, picked nothing").isFalse();
        assertThat(right(new Given(501L, 2, null, false))).as("claimed wrong, picked the key").isTrue();
    }

    @Test
    void aMultipleChoiceQuestionWithNoKeyIsNeverRight() {
        Map<Long, Key> noKey = Map.of(501L, new Key(QuestionType.MC, null));

        assertThat(MockScoring.mark(List.of(picked(501, 0)), noKey).correct()).isZero();
        assertThat(MockScoring.mark(List.of(picked(501, null)), noKey).correct()).isZero();
    }

    @Test
    void aWrittenAnswerCarriesTheStudentsOwnMarkAndNoMarkIsWrong() {
        assertThat(right(written(502, "SYN, SYN-ACK, ACK", true))).isTrue();
        assertThat(right(written(502, "SYN then ACK", false))).isFalse();
        assertThat(right(written(502, "left unmarked", null))).isFalse();
        assertThat(right(written(502, null, null))).as("left unanswered").isFalse();
    }

    @Test
    void theSheetKeepsExamOrderAndCountsWhatWasRight() {
        Sheet sheet = MockScoring.mark(List.of(written(504, "wrong", false), picked(501, 2), picked(503, 1),
            written(502, "right", true)), KEYS);

        assertThat(sheet.total()).isEqualTo(4);
        assertThat(sheet.correct()).isEqualTo(2);
        assertThat(sheet.answers()).containsExactly(
            new Marked(504, 0, null, "wrong", false),
            new Marked(501, 1, 2, null, true),
            new Marked(503, 2, 1, null, false),
            new Marked(502, 3, null, "right", true));
    }

    @Test
    void anAnswerWhoseQuestionHasNoKeyIsTheCallersMistake() {
        assertThatThrownBy(() -> MockScoring.mark(List.of(picked(999, 0)), KEYS))
            .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void theSheetCannotBeChangedAfterMarking() {
        Sheet sheet = MockScoring.mark(List.of(picked(501, 2)), KEYS);

        assertThatThrownBy(() -> sheet.answers().add(new Marked(1, 1, null, null, true)))
            .isInstanceOf(UnsupportedOperationException.class);
    }

    // ---- the figure and the clock -----------------------------------------------------------------

    @Test
    void thePercentRoundsAHalfUpAndIsZeroWithNothingToCount() {
        assertThat(MockScoring.percent(14, 20)).isEqualTo(70);
        assertThat(MockScoring.percent(1, 8)).as("12.5").isEqualTo(13);
        assertThat(MockScoring.percent(1, 3)).as("33.33").isEqualTo(33);
        assertThat(MockScoring.percent(2, 3)).as("66.67").isEqualTo(67);
        assertThat(MockScoring.percent(0, 20)).isZero();
        assertThat(MockScoring.percent(20, 20)).isEqualTo(100);
        assertThat(MockScoring.percent(0, 0)).isZero();
    }

    @Test
    void aTimeLaterThanTheLimitIsHeldToTheLimit() {
        assertThat(MockScoring.notAfter(FINISH, START)).isEqualTo(START);
        assertThat(MockScoring.notAfter(START, FINISH)).isEqualTo(START);
        assertThat(MockScoring.notAfter(START, START)).isEqualTo(START);
    }
}
