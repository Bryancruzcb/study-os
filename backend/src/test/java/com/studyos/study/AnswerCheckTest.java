package com.studyos.study;

import static org.assertj.core.api.Assertions.assertThat;

import com.studyos.domain.QuestionType;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.NullSource;
import org.junit.jupiter.params.provider.ValueSource;

class AnswerCheckTest {
    static final QuestionType MC = QuestionType.MC;
    static final QuestionType WRITTEN = QuestionType.SHORT_ANSWER;

    // ---- multiple choice ----------------------------------------------------------------------------

    @Test
    void anOptionPickedOnMultipleChoiceIsSound() {
        assertThat(AnswerCheck.refusal(MC, 2, null, null)).isEmpty();
    }

    @Test
    void anOptionThatIsNotOnTheQuestionIsStillAnAnswerAndIsMarkedWrongLater() {
        assertThat(AnswerCheck.refusal(MC, -1, null, null)).isEmpty();
        assertThat(AnswerCheck.refusal(MC, 99, null, null)).isEmpty();
    }

    @Test
    void whatElseCameWithAnOptionIsNotRead() {
        // the page's own mark and any text are ignored on multiple choice, as they always were
        assertThat(AnswerCheck.refusal(MC, 1, "the stack", true)).isEmpty();
        assertThat(AnswerCheck.refusal(MC, 1, "a".repeat(AnswerCheck.TEXT_MAX + 1), null)).isEmpty();
    }

    @Test
    void textWithNoOptionOnMultipleChoiceIsTheWrongKindOfAnswer() {
        assertThat(AnswerCheck.refusal(MC, null, "the address space", null)).contains(AnswerCheck.NEEDS_AN_OPTION);
        assertThat(AnswerCheck.refusal(MC, null, "the address space", true)).contains(AnswerCheck.NEEDS_AN_OPTION);
    }

    @ParameterizedTest
    @NullSource
    @ValueSource(strings = {"", "   ", "\n\t "})
    void nothingUsableOnMultipleChoiceIsEmpty(String text) {
        assertThat(AnswerCheck.refusal(MC, null, text, null)).contains(AnswerCheck.EMPTY);
        // a mark is not read on multiple choice, so it does not make an answer
        assertThat(AnswerCheck.refusal(MC, null, text, true)).contains(AnswerCheck.EMPTY);
    }

    // ---- a written answer ---------------------------------------------------------------------------

    @Test
    void textOnAWrittenQuestionIsSound() {
        assertThat(AnswerCheck.refusal(WRITTEN, null, "SYN, SYN-ACK, ACK", null)).isEmpty();
        assertThat(AnswerCheck.refusal(WRITTEN, null, "SYN, SYN-ACK, ACK", true)).isEmpty();
    }

    @ParameterizedTest
    @NullSource
    @ValueSource(strings = {"", "   ", "\n\t "})
    void blankTextCountsAsNoText(String text) {
        assertThat(AnswerCheck.refusal(WRITTEN, null, text, null)).contains(AnswerCheck.EMPTY);
    }

    @ParameterizedTest
    @NullSource
    @ValueSource(strings = {"", "   "})
    void theStudentsOwnMarkIsAnAnswerEvenWithNothingWritten(String text) {
        assertThat(AnswerCheck.refusal(WRITTEN, null, text, false)).isEmpty();
        assertThat(AnswerCheck.refusal(WRITTEN, null, text, true)).isEmpty();
    }

    @Test
    void anOptionOnAWrittenQuestionIsTheWrongKindOfAnswer() {
        assertThat(AnswerCheck.refusal(WRITTEN, 0, null, null)).contains(AnswerCheck.NEEDS_TEXT);
        assertThat(AnswerCheck.refusal(WRITTEN, 0, "its own calls", null)).contains(AnswerCheck.NEEDS_TEXT);
        assertThat(AnswerCheck.refusal(WRITTEN, 0, "its own calls", true)).contains(AnswerCheck.NEEDS_TEXT);
    }

    @Test
    void theLongestTextTheColumnHoldsIsSoundAndOneMoreCharacterIsNot() {
        String longest = "a".repeat(AnswerCheck.TEXT_MAX);
        assertThat(AnswerCheck.TEXT_MAX).isEqualTo(8000);
        assertThat(AnswerCheck.refusal(WRITTEN, null, longest, null)).isEmpty();
        assertThat(AnswerCheck.refusal(WRITTEN, null, longest, true)).isEmpty();
        assertThat(AnswerCheck.refusal(WRITTEN, null, longest + "a", null)).contains(AnswerCheck.TOO_LONG);
        assertThat(AnswerCheck.refusal(WRITTEN, null, longest + "a", true)).contains(AnswerCheck.TOO_LONG);
        // spaces count: the column would refuse them all the same
        assertThat(AnswerCheck.refusal(WRITTEN, null, " ".repeat(AnswerCheck.TEXT_MAX + 1), true))
            .contains(AnswerCheck.TOO_LONG);
    }

    @Test
    void aNullCharacterCannotBeStoredSoItIsRefused() {
        assertThat(AnswerCheck.refusal(WRITTEN, null, "a\u0000b", null)).contains(AnswerCheck.NULL_CHARACTER);
        assertThat(AnswerCheck.refusal(WRITTEN, null, "\u0000", true)).contains(AnswerCheck.NULL_CHARACTER);
    }

    @Test
    void theSentencesAreTheOnesThePageShows() {
        assertThat(AnswerCheck.EMPTY).isEqualTo("That answer was empty. Pick an option or write an answer.");
        assertThat(AnswerCheck.TOO_LONG).isEqualTo("A written answer is 8000 characters at most.");
        assertThat(AnswerCheck.NULL_CHARACTER).isEqualTo("A written answer cannot contain a null character.");
        assertThat(AnswerCheck.NEEDS_AN_OPTION).isEqualTo("That question is multiple choice. Pick an option.");
        assertThat(AnswerCheck.NEEDS_TEXT).isEqualTo("That question takes a written answer, not an option.");
    }
}
