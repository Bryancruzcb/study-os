package com.studyos.study;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.studyos.ReplaySafe;
import com.studyos.auth.Owned;
import com.studyos.auth.SignedIn;
import com.studyos.domain.Attempt;
import com.studyos.domain.Question;
import com.studyos.domain.QuestionType;
import java.time.LocalDate;
import java.util.List;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

@RestController
@RequestMapping("/api/study")
public class StudyController {
    private final StudyService studyService;
    private final ObjectMapper mapper;
    private final Owned owned;

    public StudyController(StudyService studyService, ObjectMapper mapper, Owned owned) {
        this.studyService = studyService;
        this.mapper = mapper;
        this.owned = owned;
    }

    /**
     * clientId is an id the browser gives the answer, so one sent twice is stored once. selfCorrect is the
     * student's own mark of a written answer, sent when the page marked it without the server; a
     * multiple-choice answer never reads it. Both are optional.
     */
    public record AnswerRequest(Long questionId, Integer answerIndex, String answerText, UUID clientId,
                                Boolean selfCorrect) {}
    public record SelfGradeRequest(boolean correct) {}
    /** Today's due questions in asking order, for a page that will work through them with no connection. */
    public record QueueView(LocalDate day, List<QuestionView> questions) {}

    @GetMapping("/next")
    public ResponseEntity<QuestionView> next(@AuthenticationPrincipal SignedIn me, @RequestParam Long courseId) {
        owned.course(me.id(), courseId);
        return studyService.next(courseId)
            .map(q -> ResponseEntity.ok(QuestionView.from(q, mapper)))
            .orElse(ResponseEntity.noContent().build());
    }

    @GetMapping("/queue")
    public QueueView queue(@AuthenticationPrincipal SignedIn me, @RequestParam Long courseId) {
        owned.course(me.id(), courseId);
        StudyService.Today today = studyService.queue(courseId);
        return new QueueView(today.day(),
            today.questions().stream().map(q -> QuestionView.from(q, mapper)).toList());
    }

    @PostMapping("/answer")
    public AnswerResult answer(@AuthenticationPrincipal SignedIn me, @RequestBody AnswerRequest req) {
        Question question = owned.question(me.id(), req.questionId());
        // an answer that carries an id is recorded once: a second copy gets the first one's result back
        Attempt attempt = req.clientId() == null ? record(question, req)
            : ReplaySafe.once(() -> owned.attemptByClientId(me.id(), req.clientId()), () -> record(question, req));
        return AnswerResult.from(attempt, mapper);
    }

    private Attempt record(Question question, AnswerRequest req) {
        // refused as the sender's mistake, not a server fault, and before any model is called: a page that
        // queued this answer while it had no connection drops a refusal and would send a fault again for ever
        AnswerCheck.refusal(question.type, req.answerIndex(), req.answerText(), req.selfCorrect())
            .ifPresent(StudyController::refuse);
        if (question.type == QuestionType.MC) {
            return studyService.answerMc(req.questionId(), req.answerIndex(), req.clientId());
        }
        // the student's own mark counts for a written answer only; on multiple choice it is not read at all
        if (req.selfCorrect() != null) {
            return studyService.answerSelfMarked(req.questionId(), req.answerText(), req.selfCorrect(), req.clientId());
        }
        return studyService.answerShort(req.questionId(), req.answerText(), req.clientId());
    }

    private static void refuse(String sentence) {
        throw new ResponseStatusException(HttpStatus.BAD_REQUEST, sentence);
    }

    @PostMapping("/attempts/{id}/override")
    public Attempt override(@AuthenticationPrincipal SignedIn me, @PathVariable Long id) {
        owned.attempt(me.id(), id);
        return studyService.override(id);
    }

    @PostMapping("/attempts/{id}/self-grade")
    public Attempt selfGrade(@AuthenticationPrincipal SignedIn me, @PathVariable Long id,
                             @RequestBody SelfGradeRequest req) {
        owned.attempt(me.id(), id);
        return studyService.selfGrade(id, req.correct());
    }
}
