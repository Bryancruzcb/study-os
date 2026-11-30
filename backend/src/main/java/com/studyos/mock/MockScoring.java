package com.studyos.mock;

import com.studyos.domain.QuestionType;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;

/**
 * The rules a finished mock exam is checked and marked by. Calculations only: what the browser sent and
 * the answer keys go in, and a refusal or the marked sheet comes out. Nothing here reads a clock or a
 * database, so every rule is tested without either.
 */
public final class MockScoring {
    private MockScoring() {}

    public static final int ANSWERS_MAX = 200;
    public static final int MINUTES_MAX = 600;
    // mock_answer.answer_text is a varchar(8000)
    public static final int TEXT_MAX = 8000;

    /** One answer as the browser sent it, in exam order. correct is the student's own mark of a written answer. */
    public record Given(Long questionId, Integer picked, String text, Boolean correct) {}

    /** What a question is marked against. */
    public record Key(QuestionType type, Integer correctIndex) {}

    /** An answer after marking. position is its place in the mock, from 0. */
    public record Marked(long questionId, int position, Integer picked, String text, boolean correct) {}

    public record Sheet(List<Marked> answers, int total, int correct) {
        public Sheet {
            answers = List.copyOf(answers);
        }
    }

    /**
     * Why a mock cannot be saved, as a sentence for the page, or empty when its shape is sound. This
     * looks only at what was sent. Whether each question belongs to the exam's course is the caller's
     * check, since it needs the questions.
     */
    public static Optional<String> refusal(Instant startedAt, Instant finishedAt, Integer minutes,
                                           List<Given> answers) {
        if (startedAt == null || finishedAt == null) {
            return Optional.of("A mock exam needs the time it started and the time it finished.");
        }
        if (finishedAt.isBefore(startedAt)) {
            return Optional.of("A mock exam cannot finish before it starts.");
        }
        // No browser reports a time before 1970, and the database cannot hold one from far enough back.
        // The finish is not before the start, so the start is the only one to check.
        if (startedAt.isBefore(Instant.EPOCH)) {
            return Optional.of("A mock exam's times cannot be before 1970.");
        }
        if (minutes == null || minutes < 1 || minutes > MINUTES_MAX) {
            return Optional.of("A mock exam's time limit is 1 to " + MINUTES_MAX + " minutes.");
        }
        if (answers == null || answers.isEmpty() || answers.size() > ANSWERS_MAX) {
            return Optional.of("A mock exam has 1 to " + ANSWERS_MAX + " answers.");
        }
        Set<Long> seen = new HashSet<>();
        for (Given answer : answers) {
            if (answer == null || answer.questionId() == null) {
                return Optional.of("Every answer in a mock exam names its question.");
            }
            if (!seen.add(answer.questionId())) {
                return Optional.of("A mock exam asks each question once.");
            }
            if (answer.text() != null && answer.text().length() > TEXT_MAX) {
                return Optional.of("A written answer is " + TEXT_MAX + " characters at most.");
            }
            // Postgres holds every character in a text column but this one
            if (answer.text() != null && answer.text().indexOf('\u0000') >= 0) {
                return Optional.of("A written answer cannot contain a null character.");
            }
        }
        return Optional.empty();
    }

    /**
     * Marks every answer, keeping exam order. Multiple choice is right only when the option picked is the
     * key, whatever the browser claimed, so an unanswered one is wrong. A written answer carries the
     * student's own mark, and no mark is wrong. Every answer's question must have a key.
     */
    public static Sheet mark(List<Given> answers, Map<Long, Key> keys) {
        List<Marked> marked = new ArrayList<>();
        int correct = 0;
        for (int position = 0; position < answers.size(); position++) {
            Given answer = answers.get(position);
            Key key = keys.get(answer.questionId());
            if (key == null) throw new IllegalArgumentException("no key for question " + answer.questionId());
            boolean right = isRight(answer, key);
            if (right) correct++;
            marked.add(new Marked(answer.questionId(), position, answer.picked(), answer.text(), right));
        }
        return new Sheet(marked, marked.size(), correct);
    }

    static boolean isRight(Given answer, Key key) {
        if (key.type() == QuestionType.MC) {
            return answer.picked() != null && answer.picked().equals(key.correctIndex());
        }
        return Boolean.TRUE.equals(answer.correct());
    }

    /** part out of whole as a whole percent, a half rounding up, and 0 when there is no whole. */
    public static int percent(long part, long whole) {
        if (whole <= 0) return 0;
        return (int) ((200 * part + whole) / (2 * whole));
    }

    /** The earlier of the two: a time a browser reported, held to a limit the server trusts. */
    public static Instant notAfter(Instant reported, Instant limit) {
        return reported.isAfter(limit) ? limit : reported;
    }
}
