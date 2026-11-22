package com.studyos.study;

import java.time.Instant;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.function.BinaryOperator;

/**
 * Which question each due topic is asked with. "Next question" and "today's queue" both come from this
 * one rule, so the queue a phone saves for offline use is the list the server would have asked one by one.
 */
public final class StudyQueue {
    private StudyQueue() {}

    /** A question a due topic could be asked with, and when it was last answered: null when it never was. */
    public record Candidate(long questionId, long conceptId, Instant lastAttemptAt) {}

    // the question answered longest ago, one never answered before any that was, and the lower id on a tie
    private static final Comparator<Candidate> LEAST_RECENTLY_ANSWERED = Comparator
        .comparing(Candidate::lastAttemptAt, Comparator.nullsFirst(Comparator.naturalOrder()))
        .thenComparingLong(Candidate::questionId);

    /**
     * One question id for each topic, in the order the topics are given. A topic with no candidate is
     * skipped, because there is nothing to ask about it.
     */
    public static List<Long> picks(List<Long> conceptsInAskingOrder, List<Candidate> candidates) {
        Map<Long, Candidate> pick = new HashMap<>();
        for (Candidate candidate : candidates) {
            pick.merge(candidate.conceptId(), candidate, BinaryOperator.minBy(LEAST_RECENTLY_ANSWERED));
        }
        return conceptsInAskingOrder.stream()
            .distinct()
            .map(pick::get)
            .filter(Objects::nonNull)
            .map(Candidate::questionId)
            .toList();
    }
}
