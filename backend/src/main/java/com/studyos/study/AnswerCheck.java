package com.studyos.study;

import com.studyos.domain.QuestionType;
import java.util.Optional;

/**
 * Whether a study answer can be recorded, from what was sent and the kind of question it is for. A
 * calculation: nothing here reads a database or calls a model, so an answer that could never be stored
 * is turned down before either is touched.
 *
 * <p>Every refusal is the sender's mistake and goes out as a 400. That matters to a page that queued
 * the answer while it had no connection: it drops a write the server refuses, and would send one the
 * server failed on again for ever.
 */
public final class AnswerCheck {
    private AnswerCheck() {}

    // attempt.given_answer is a varchar(8000)
    public static final int TEXT_MAX = 8000;

    static final String EMPTY = "That answer was empty. Pick an option or write an answer.";
    static final String TOO_LONG = "A written answer is " + TEXT_MAX + " characters at most.";
    static final String NULL_CHARACTER = "A written answer cannot contain a null character.";
    static final String NEEDS_AN_OPTION = "That question is multiple choice. Pick an option.";
    static final String NEEDS_TEXT = "That question takes a written answer, not an option.";

    /**
     * Why the answer cannot be recorded, as a sentence for the page, or empty when it can. On multiple
     * choice only the option is read, so text or a mark sent beside one is ignored. On a written
     * question the student's own mark is an answer even with nothing written; without a mark, blank
     * text is no answer.
     */
    public static Optional<String> refusal(QuestionType type, Integer answerIndex, String answerText,
                                           Boolean selfCorrect) {
        boolean wrote = answerText != null && !answerText.isBlank();
        if (type == QuestionType.MC) {
            if (answerIndex != null) return Optional.empty();
            return Optional.of(wrote ? NEEDS_AN_OPTION : EMPTY);
        }
        if (answerIndex != null) return Optional.of(NEEDS_TEXT);
        if (answerText != null && answerText.length() > TEXT_MAX) return Optional.of(TOO_LONG);
        // Postgres holds every character in a text column but this one
        if (answerText != null && answerText.indexOf('\u0000') >= 0) return Optional.of(NULL_CHARACTER);
        if (selfCorrect == null && !wrote) return Optional.of(EMPTY);
        return Optional.empty();
    }
}
