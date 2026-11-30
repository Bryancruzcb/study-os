package com.studyos.study;

import com.studyos.domain.*;
import com.studyos.exam.ExamPlanner;
import com.studyos.repo.*;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

@Service
public class StudyService {
    private final QuestionRepo questionRepo;
    private final AttemptRepo attemptRepo;
    private final ReviewStateRepo reviewStateRepo;
    private final Clock clock;
    private final GradingService gradingService;
    private final ExamPlanner examPlanner;

    public StudyService(QuestionRepo questionRepo, AttemptRepo attemptRepo,
                        ReviewStateRepo reviewStateRepo, Clock clock, GradingService gradingService,
                        ExamPlanner examPlanner) {
        this.questionRepo = questionRepo;
        this.attemptRepo = attemptRepo;
        this.reviewStateRepo = reviewStateRepo;
        this.clock = clock;
        this.gradingService = gradingService;
        this.examPlanner = examPlanner;
    }

    /** Today's questions in the order they are asked, one a due topic, and the day they are for. */
    public record Today(LocalDate day, List<Question> questions) {}

    /** The question to ask now: the first of today's queue. */
    public Optional<Question> next(Long courseId) {
        return picks(courseId, LocalDate.now(clock)).stream().findFirst().flatMap(questionRepo::findById);
    }

    /** Everything next() would ask today if each answer left the rest of the queue as it is, in that order. */
    public Today queue(Long courseId) {
        LocalDate today = LocalDate.now(clock);
        List<Long> picks = picks(courseId, today);
        if (picks.isEmpty()) return new Today(today, List.of());
        Map<Long, Question> byId = new HashMap<>();
        for (Question q : questionRepo.findWithLectureByIdIn(picks)) byId.put(q.id, q);
        return new Today(today, picks.stream().map(byId::get).filter(Objects::nonNull).toList());
    }

    /* The ids of today's questions in asking order. next() and queue() both read this, so the two cannot
       come to disagree about the order or about which question a topic gets. The reads do not grow with
       the number of due topics: the due topics with their lectures, the plan's order (which reads the
       course's exams), and one row a candidate. */
    private List<Long> picks(Long courseId, LocalDate today) {
        // an exam plan moves due dates, so the course is planned up to today before the queue is read
        examPlanner.ensureToday(courseId);
        List<ReviewState> due = examPlanner.askingOrder(courseId,
            reviewStateRepo.findByConceptCourseIdAndDueDateLessThanEqualOrderByDueDateAsc(courseId, today));
        if (due.isEmpty()) return List.of();
        List<StudyQueue.Candidate> candidates = questionRepo
            .findDueCandidates(courseId, today, QuestionStatus.ACTIVE).stream()
            .map(row -> new StudyQueue.Candidate(row.getQuestionId(), row.getConceptId(), row.getLastAttemptAt()))
            .toList();
        return StudyQueue.picks(due.stream().map(rs -> rs.concept.id).toList(), candidates);
    }

    /* clientId, here and on the other answers, is the id the browser gave the answer, or null. It is
       stored with the attempt, and the unique index on it refuses a second copy of the same answer. */
    @Transactional
    public Attempt answerMc(Long questionId, int answerIndex, UUID clientId) {
        Question q = questionRepo.findById(questionId).orElseThrow();
        if (q.type != QuestionType.MC) throw new IllegalArgumentException("not an MC question");
        boolean correct = q.correctIndex != null && q.correctIndex == answerIndex;
        Attempt a = new Attempt();
        a.question = q;
        a.givenAnswer = String.valueOf(answerIndex);
        a.verdict = correct ? Verdict.CORRECT : Verdict.INCORRECT;
        a.score = correct ? 1.0 : 0.0;
        a.createdAt = Instant.now(clock);
        a.clientId = clientId;
        applySchedule(a, correct);
        return attemptRepo.save(a);
    }

    @Transactional
    public Attempt answerShort(Long questionId, String answerText, UUID clientId) {
        Question q = questionRepo.findById(questionId).orElseThrow();
        if (q.type != QuestionType.SHORT_ANSWER) throw new IllegalArgumentException("not a short-answer question");
        GradingService.GradeOutcome out = gradingService.gradeShortAnswer(q, answerText);
        Attempt a = new Attempt();
        a.question = q;
        a.givenAnswer = answerText;
        a.verdict = out.verdict();
        a.graderVerdict = out.verdict();
        a.score = out.score();
        a.feedback = out.feedback();
        a.graderRaw = out.graderRaw();
        a.createdAt = Instant.now(clock);
        a.clientId = clientId;
        if (out.verdict() != Verdict.PENDING) {
            applySchedule(a, out.verdict() == Verdict.CORRECT);
        }
        return attemptRepo.save(a);
    }

    /**
     * A written answer the student marked against the model answer, which is how the page marks one with
     * no connection. No model is called and no grader verdict is recorded, so the grader-agreement
     * figure never counts it. The schedule moves as it does for any graded answer.
     */
    @Transactional
    public Attempt answerSelfMarked(Long questionId, String answerText, boolean correct, UUID clientId) {
        Question q = questionRepo.findById(questionId).orElseThrow();
        if (q.type != QuestionType.SHORT_ANSWER) throw new IllegalArgumentException("not a short-answer question");
        Attempt a = new Attempt();
        a.question = q;
        a.givenAnswer = answerText;
        a.verdict = correct ? Verdict.CORRECT : Verdict.INCORRECT;
        a.score = correct ? 1.0 : 0.0;
        a.createdAt = Instant.now(clock);
        a.clientId = clientId;
        applySchedule(a, correct);
        return attemptRepo.save(a);
    }

    @Transactional
    public Attempt override(Long attemptId) {
        Attempt a = attemptRepo.findById(attemptId).orElseThrow();
        if (a.verdict == Verdict.PENDING) throw conflict("That answer has not been marked yet. Mark it yourself first.");
        requireLatestAttemptForConcept(a);
        Long conceptId = a.question.concept.id;
        ReviewState rs = reviewStateRepo.findByConceptId(conceptId).orElseThrow();
        // revert to the snapshot taken when this attempt's schedule update was applied
        rs.intervalDays = a.prevInterval;
        rs.ease = a.prevEase;
        rs.streak = a.prevStreak;
        rs.dueDate = a.prevDueDate;
        boolean flipped = a.verdict == Verdict.INCORRECT; // new verdict is the flip
        a.verdict = flipped ? Verdict.CORRECT : Verdict.INCORRECT;
        a.score = flipped ? 1.0 : 0.0;
        // only a real grader judgment can be disagreed with (PENDING means the grader
        // produced none); the assignment is total, so agreement always clears the flag
        a.overridden = a.graderVerdict != null && a.graderVerdict != Verdict.PENDING
            && a.verdict != a.graderVerdict;
        Sm2Scheduler.apply(rs, flipped, LocalDate.now(clock));
        examPlanner.keepBeforeExam(rs);
        reviewStateRepo.save(rs);
        return attemptRepo.save(a);
    }

    @Transactional
    public Attempt selfGrade(Long attemptId, boolean correct) {
        Attempt a = attemptRepo.findById(attemptId).orElseThrow();
        if (a.verdict != Verdict.PENDING) throw conflict("That answer is already marked.");
        requireLatestAttemptForConcept(a);
        a.verdict = correct ? Verdict.CORRECT : Verdict.INCORRECT;
        a.score = correct ? 1.0 : 0.0;
        applySchedule(a, correct);
        return attemptRepo.save(a);
    }

    /**
     * Both override and selfGrade apply a schedule update from the attempt's own snapshot, and a
     * snapshot can only undo the newest update. Acting on an older attempt would stack an update on
     * a stale snapshot, so the newer attempt's revert would then discard it. One method, so the two
     * callers cannot drift apart about which attempts they will act on.
     */
    private void requireLatestAttemptForConcept(Attempt a) {
        Attempt latest = attemptRepo
            .findTopByQuestionConceptIdOrderByCreatedAtDesc(a.question.concept.id).orElseThrow();
        if (!latest.id.equals(a.id)) throw conflict("Only the newest answer on a topic can be changed.");
    }

    /* The attempt is not in a state the request can act on. That is a 409 with the reason, not a fault:
       the id alone decides it, and a fault would tell the page to send the same request again. */
    private static ResponseStatusException conflict(String sentence) {
        return new ResponseStatusException(HttpStatus.CONFLICT, sentence);
    }

    /** Snapshot the concept's ReviewState onto the attempt, then apply SM-2. Reused by grading paths. */
    void applySchedule(Attempt a, boolean correct) {
        ReviewState rs = reviewStateRepo.findByConceptId(a.question.concept.id).orElseThrow();
        a.prevInterval = rs.intervalDays;
        a.prevEase = rs.ease;
        a.prevStreak = rs.streak;
        a.prevDueDate = rs.dueDate;
        Sm2Scheduler.apply(rs, correct, LocalDate.now(clock));
        // an interval can run past an exam; the review comes back before it instead
        examPlanner.keepBeforeExam(rs);
        reviewStateRepo.save(rs);
    }
}
