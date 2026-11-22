package com.studyos.readiness;

import com.studyos.domain.Verdict;
import com.studyos.mock.MockScoring;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * How ready a student is for each exam still ahead, worked out from what the app already stores.
 *
 * <p>A topic is a concept with a question that can still be asked, and an exam covers the topics of the
 * lectures it lists. A topic's outcomes are its graded study answers and its answers in saved mock exams,
 * in time order, and its run is the number of right ones at the end of that list. No outcome is NEW, a
 * wrong last one is WEAK, a run of one is SHAKY and a run of two or more is SECURE. The exam's figure is
 * the share of its topics that are secure, with a shaky one counting half.
 *
 * <p>This is a calculation: the same facts in give the same answer out. Today is handed in, nothing is
 * read from a clock or a database, and nothing is written. It does not model forgetting, because the
 * study plan already puts every started topic's next review before its exam.
 */
public final class Readiness {
    private Readiness() {}

    /** The most topics an exam's "work on these" list names. */
    public static final int WEAKEST_MAX = 5;

    public enum Standing { NEW, WEAK, SHAKY, SECURE }

    // ---- what goes in ------------------------------------------------------------------------------

    /** An exam, its day and the lectures it lists. */
    public record ExamScope(long examId, LocalDate date, Set<Long> lectureIds) {
        public ExamScope {
            lectureIds = Set.copyOf(lectureIds);
        }
    }

    /** A concept and where it came from. It is a topic only while askable: a question of it is still ACTIVE. */
    public record Topic(long conceptId, String name, long lectureId, String lecture, String lectureTitle,
                        String sourcePages, boolean askable) {}

    /** One study answer to a question of a concept. PENDING ones are handed in too and count for nothing. */
    public record StudyAnswer(long conceptId, long attemptId, Instant at, Verdict verdict) {}

    /** One question of a saved mock exam: its concept, the mock and when that finished, its place, its mark. */
    public record MockMark(long conceptId, UUID mockId, Instant finishedAt, int position, boolean correct) {}

    /** A saved mock exam and the exam it was sat for. */
    public record SavedMock(UUID id, long examId, Instant finishedAt, int correct, int total) {}

    // ---- what comes out ----------------------------------------------------------------------------

    /** Where a topic stands. attempts and correct count outcomes, study answers and mock answers alike. */
    public record TopicStanding(long conceptId, String name, long lectureId, String lecture, String lectureTitle,
                            String sourcePages, Standing standing, int attempts, int correct) {}

    public record LastMock(UUID id, Instant finishedAt, int correct, int total, int percent) {}

    /** One exam's figure. lastMock is null until a mock has been saved for the exam. */
    public record ExamReadiness(long examId, int percent, int topics, int secure, int shaky, int weak,
                                int notStarted, List<TopicStanding> weakest, int mocks, LastMock lastMock) {}

    // ---- the calculation ---------------------------------------------------------------------------

    /**
     * One entry for each exam dated today or later, by date and then id. A mock answer is evidence for
     * its topic whichever exam the mock was sat for.
     */
    public static List<ExamReadiness> of(LocalDate today, List<ExamScope> exams, List<Topic> topics,
                                         List<StudyAnswer> studyAnswers, List<MockMark> mockMarks,
                                         List<SavedMock> mocks) {
        Map<Long, Tally> tallies = tallies(studyAnswers, mockMarks);
        return exams.stream()
            .filter(exam -> !exam.date().isBefore(today))
            .sorted(Comparator.comparing(ExamScope::date).thenComparing(ExamScope::examId))
            .map(exam -> forExam(exam, topics, tallies, mocks))
            .toList();
    }

    private static ExamReadiness forExam(ExamScope exam, List<Topic> topics, Map<Long, Tally> tallies,
                                         List<SavedMock> mocks) {
        List<TopicStanding> covered = topics.stream()
            .filter(topic -> topic.askable() && exam.lectureIds().contains(topic.lectureId()))
            .map(topic -> standingOf(topic, tallies.getOrDefault(topic.conceptId(), Tally.NONE)))
            .toList();
        int secure = count(covered, Standing.SECURE);
        int shaky = count(covered, Standing.SHAKY);
        List<TopicStanding> weakest = covered.stream()
            .filter(topic -> topic.standing() == Standing.WEAK || topic.standing() == Standing.SHAKY)
            .sorted(WEAKEST_FIRST)
            .limit(WEAKEST_MAX)
            .toList();
        List<SavedMock> sat = mocks.stream().filter(mock -> mock.examId() == exam.examId()).toList();
        LastMock lastMock = sat.stream()
            .max(Comparator.comparing(SavedMock::finishedAt).thenComparing(SavedMock::id))
            .map(mock -> new LastMock(mock.id(), mock.finishedAt(), mock.correct(), mock.total(),
                MockScoring.percent(mock.correct(), mock.total())))
            .orElse(null);
        // a secure topic counts 1 and a shaky one a half, so both sides are doubled to stay in whole numbers
        int percent = MockScoring.percent(2L * secure + shaky, 2L * covered.size());
        return new ExamReadiness(exam.examId(), percent, covered.size(), secure, shaky,
            count(covered, Standing.WEAK), count(covered, Standing.NEW), weakest, sat.size(), lastMock);
    }

    private static int count(List<TopicStanding> topics, Standing standing) {
        return (int) topics.stream().filter(topic -> topic.standing() == standing).count();
    }

    // WEAK before SHAKY, then the lower share right, then the more answers, then the older concept
    private static final Comparator<TopicStanding> WEAKEST_FIRST = Comparator
        .comparing((TopicStanding topic) -> topic.standing() == Standing.WEAK ? 0 : 1)
        .thenComparing(Readiness::byAccuracy)
        .thenComparing(Comparator.comparingInt(TopicStanding::attempts).reversed())
        .thenComparingLong(TopicStanding::conceptId);

    // correct/attempts compared by cross-multiplying, so two shares are never compared as rounded decimals
    private static int byAccuracy(TopicStanding a, TopicStanding b) {
        return Long.compare((long) a.correct() * b.attempts(), (long) b.correct() * a.attempts());
    }

    private static TopicStanding standingOf(Topic topic, Tally tally) {
        return new TopicStanding(topic.conceptId(), topic.name(), topic.lectureId(), topic.lecture(),
            topic.lectureTitle(), topic.sourcePages(), standing(tally), tally.attempts(), tally.correct());
    }

    static Standing standing(Tally tally) {
        if (tally.attempts() == 0) return Standing.NEW;
        if (tally.run() == 0) return Standing.WEAK;
        return tally.run() == 1 ? Standing.SHAKY : Standing.SECURE;
    }

    /** A topic's outcomes summed up: how many, how many right, and how many right in a row at the end. */
    record Tally(int attempts, int correct, int run) {
        static final Tally NONE = new Tally(0, 0, 0);

        Tally then(boolean right) {
            return new Tally(attempts + 1, correct + (right ? 1 : 0), right ? run + 1 : 0);
        }
    }

    /* One right-or-wrong result for a topic. A study answer falls at the time it was received. A mock
       answer falls at the time its mock finished, and then by its place in the mock. The remaining keys
       only make the order the same on every run when two results share an instant. */
    private record Outcome(long conceptId, Instant at, int source, UUID mockId, long sequence, boolean correct) {
        static final Comparator<Outcome> IN_TIME_ORDER = Comparator
            .comparing(Outcome::at)
            .thenComparingInt(Outcome::source)
            .thenComparing(Outcome::mockId, Comparator.nullsFirst(Comparator.naturalOrder()))
            .thenComparingLong(Outcome::sequence);
    }

    private static Map<Long, Tally> tallies(List<StudyAnswer> studyAnswers, List<MockMark> mockMarks) {
        List<Outcome> outcomes = new ArrayList<>();
        for (StudyAnswer answer : studyAnswers) {
            // a PENDING answer was never judged, so it is no outcome at all
            if (answer.verdict() != Verdict.CORRECT && answer.verdict() != Verdict.INCORRECT) continue;
            outcomes.add(new Outcome(answer.conceptId(), answer.at(), 0, null, answer.attemptId(),
                answer.verdict() == Verdict.CORRECT));
        }
        for (MockMark mark : mockMarks) {
            outcomes.add(new Outcome(mark.conceptId(), mark.finishedAt(), 1, mark.mockId(), mark.position(),
                mark.correct()));
        }
        outcomes.sort(Outcome.IN_TIME_ORDER);
        Map<Long, Tally> tallies = new HashMap<>();
        for (Outcome outcome : outcomes) {
            tallies.put(outcome.conceptId(),
                tallies.getOrDefault(outcome.conceptId(), Tally.NONE).then(outcome.correct()));
        }
        return tallies;
    }
}
