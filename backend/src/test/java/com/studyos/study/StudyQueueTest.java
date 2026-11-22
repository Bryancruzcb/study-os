package com.studyos.study;

import static org.assertj.core.api.Assertions.assertThat;

import com.studyos.study.StudyQueue.Candidate;
import java.time.Instant;
import java.util.List;
import org.junit.jupiter.api.Test;

/** The rule that picks each due topic's question, with nothing but values in and ids out. */
class StudyQueueTest {
    static final Instant MONDAY = Instant.parse("2026-08-31T10:00:00Z");
    static final Instant SUNDAY = Instant.parse("2026-08-30T10:00:00Z");

    @Test
    void noTopicsAndNoCandidatesIsAnEmptyQueue() {
        assertThat(StudyQueue.picks(List.of(), List.of())).isEmpty();
        assertThat(StudyQueue.picks(List.of(5L), List.of())).isEmpty();
        assertThat(StudyQueue.picks(List.of(), List.of(new Candidate(9, 5, null)))).isEmpty();
    }

    @Test
    void theQueueKeepsTheOrderTheTopicsAreGivenInNotTheCandidates() {
        List<Candidate> candidates = List.of(new Candidate(50, 5, null), new Candidate(60, 6, null),
            new Candidate(70, 7, null));

        assertThat(StudyQueue.picks(List.of(7L, 5L, 6L), candidates)).containsExactly(70L, 50L, 60L);
    }

    @Test
    void aTopicIsAskedWithTheQuestionAnsweredLongestAgo() {
        List<Candidate> candidates = List.of(new Candidate(51, 5, MONDAY), new Candidate(52, 5, SUNDAY));

        assertThat(StudyQueue.picks(List.of(5L), candidates)).containsExactly(52L);
    }

    @Test
    void aQuestionNeverAnsweredComesBeforeAnyThatWas() {
        List<Candidate> candidates = List.of(new Candidate(51, 5, Instant.EPOCH), new Candidate(52, 5, null));

        assertThat(StudyQueue.picks(List.of(5L), candidates)).containsExactly(52L);
    }

    @Test
    void aTieGoesToTheLowerQuestionIdWhateverOrderTheCandidatesComeIn() {
        assertThat(StudyQueue.picks(List.of(5L),
            List.of(new Candidate(53, 5, null), new Candidate(51, 5, null), new Candidate(52, 5, null))))
            .containsExactly(51L);
        assertThat(StudyQueue.picks(List.of(5L),
            List.of(new Candidate(53, 5, MONDAY), new Candidate(52, 5, MONDAY))))
            .containsExactly(52L);
    }

    @Test
    void aTopicWithNothingToAskIsSkippedAndTheRestKeepTheirPlaces() {
        List<Candidate> candidates = List.of(new Candidate(50, 5, null), new Candidate(70, 7, null));

        assertThat(StudyQueue.picks(List.of(5L, 6L, 7L), candidates)).containsExactly(50L, 70L);
    }

    @Test
    void aCandidateOfATopicThatIsNotDueIsNeverAsked() {
        List<Candidate> candidates = List.of(new Candidate(50, 5, null), new Candidate(90, 9, null));

        assertThat(StudyQueue.picks(List.of(5L), candidates)).containsExactly(50L);
    }

    @Test
    void aTopicListedTwiceIsAskedOnce() {
        assertThat(StudyQueue.picks(List.of(5L, 6L, 5L),
            List.of(new Candidate(50, 5, null), new Candidate(60, 6, null))))
            .containsExactly(50L, 60L);
    }

    @Test
    void theFirstOfTheQueueIsWhatIsAskedNextOnceTheTopicsBeforeItAreAnswered() {
        // answering a topic takes it off the due list and leaves the others' candidates as they were
        List<Long> topics = List.of(7L, 5L, 6L);
        List<Candidate> candidates = List.of(new Candidate(51, 5, MONDAY), new Candidate(52, 5, SUNDAY),
            new Candidate(60, 6, null), new Candidate(70, 7, MONDAY));
        List<Long> queue = StudyQueue.picks(topics, candidates);

        for (int answered = 0; answered < topics.size(); answered++) {
            List<Long> left = topics.subList(answered, topics.size());
            assertThat(StudyQueue.picks(left, candidates).get(0)).isEqualTo(queue.get(answered));
        }
    }
}
