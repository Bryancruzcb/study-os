package com.studyos.mock;

import com.studyos.domain.Exam;
import com.studyos.domain.MockAnswer;
import com.studyos.domain.MockExam;
import com.studyos.domain.Question;
import com.studyos.repo.MockAnswerRepo;
import com.studyos.repo.MockExamRepo;
import com.studyos.repo.QuestionRepo;
import java.time.Clock;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

/**
 * Saves a finished mock exam and lists an exam's mocks. The browser deals the questions, runs the
 * clock and collects the student's marks; this checks what it sent, marks the multiple choice again
 * and stores the result. Nothing here records a study attempt or moves a review date. The caller has
 * already checked the exam is the account's own, and that the mock's id is not saved yet.
 */
@Service
public class MockExamService {
    private final MockExamRepo mockExamRepo;
    private final MockAnswerRepo mockAnswerRepo;
    private final QuestionRepo questionRepo;
    private final Clock clock;

    public MockExamService(MockExamRepo mockExamRepo, MockAnswerRepo mockAnswerRepo, QuestionRepo questionRepo,
                           Clock clock) {
        this.mockExamRepo = mockExamRepo;
        this.mockAnswerRepo = mockAnswerRepo;
        this.questionRepo = questionRepo;
        this.clock = clock;
    }

    /** A finished mock as the browser sends it. The answers are in exam order. */
    public record MockRequest(Instant startedAt, Instant finishedAt, Integer minutes, List<MockScoring.Given> answers) {}

    /** A saved mock as the page shows it. minutes is the time limit; the time used is finishedAt less startedAt. */
    public record MockView(UUID id, Long examId, Instant startedAt, Instant finishedAt, int minutes, int total,
                           int correct, int percent) {
        public static MockView from(MockExam mock) {
            return new MockView(mock.id, mock.exam.id, mock.startedAt, mock.finishedAt, mock.minutes, mock.total,
                mock.correct, MockScoring.percent(mock.correct, mock.total));
        }
    }

    /**
     * Stores the mock under the id the browser chose. A mock that breaks a rule is turned down with a 400
     * that says which. A second copy of an id is refused by the primary key, which the caller turns into
     * the copy already saved.
     */
    @Transactional
    public MockExam record(Exam exam, UUID mockId, MockRequest request) {
        MockScoring.refusal(request.startedAt(), request.finishedAt(), request.minutes(), request.answers())
            .ifPresent(MockExamService::refuse);
        Map<Long, Question> questions = questionsOf(exam, request.answers());
        Map<Long, MockScoring.Key> keys = new HashMap<>();
        questions.forEach((id, question) -> keys.put(id, new MockScoring.Key(question.type, question.correctIndex)));
        MockScoring.Sheet sheet = MockScoring.mark(request.answers(), keys);

        // The database keeps microseconds, so the times are cut to that before they are stored: the mock
        // this returns then reads the same as the one a second PUT of its id reads back.
        Instant now = Instant.now(clock).truncatedTo(ChronoUnit.MICROS);
        MockExam mock = new MockExam();
        mock.id = mockId;
        mock.exam = exam;
        // a browser's clock can run ahead; nothing is recorded as finished later than it arrived
        mock.finishedAt = MockScoring.notAfter(request.finishedAt().truncatedTo(ChronoUnit.MICROS), now);
        mock.startedAt = MockScoring.notAfter(request.startedAt().truncatedTo(ChronoUnit.MICROS), mock.finishedAt);
        mock.minutes = request.minutes();
        mock.total = sheet.total();
        mock.correct = sheet.correct();
        mock.createdAt = now;
        // flushed, so a second copy of the id is refused here and not at some later statement
        MockExam saved = mockExamRepo.saveAndFlush(mock);
        mockAnswerRepo.saveAll(sheet.answers().stream().map(marked -> {
            MockAnswer answer = new MockAnswer();
            answer.mockExam = saved;
            answer.question = questions.get(marked.questionId());
            answer.position = marked.position();
            answer.picked = marked.picked();
            answer.answerText = marked.text();
            answer.correct = marked.correct();
            return answer;
        }).toList());
        return saved;
    }

    /** An exam's mocks, newest first. */
    @Transactional(readOnly = true)
    public List<MockExam> list(Long examId) {
        return mockExamRepo.findByExamIdOrderByFinishedAtDescCreatedAtDescIdDesc(examId);
    }

    /* The questions the answers name, in one read. One that is missing, or in another course, turns the
       whole mock down the same way, so an id tried here says nothing about anyone else's questions. */
    private Map<Long, Question> questionsOf(Exam exam, List<MockScoring.Given> answers) {
        List<Long> ids = answers.stream().map(MockScoring.Given::questionId).toList();
        Map<Long, Question> found = new HashMap<>();
        for (Question question : questionRepo.findWithLectureByIdIn(ids)) {
            if (question.concept.course.id.equals(exam.course.id)) found.put(question.id, question);
        }
        if (found.size() != ids.size()) refuse("Every question in a mock exam comes from the exam's course.");
        return found;
    }

    private static void refuse(String sentence) {
        throw new ResponseStatusException(HttpStatus.BAD_REQUEST, sentence);
    }
}
