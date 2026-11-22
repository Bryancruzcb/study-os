package com.studyos.mock;

import com.studyos.ReplaySafe;
import com.studyos.auth.Owned;
import com.studyos.auth.SignedIn;
import com.studyos.domain.Exam;
import com.studyos.mock.MockExamService.MockRequest;
import com.studyos.mock.MockExamService.MockView;
import java.util.List;
import java.util.UUID;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.*;

/**
 * Timed mock exams. The browser sits the whole mock, offline if it has to, and saves the result with one
 * PUT under an id it chose, so a save sent twice is stored once and answers the same both times.
 */
@RestController
@RequestMapping("/api")
public class MockExamController {
    private final MockExamService mocks;
    private final Owned owned;

    public MockExamController(MockExamService mocks, Owned owned) {
        this.mocks = mocks;
        this.owned = owned;
    }

    @PutMapping("/exams/{examId}/mocks/{mockId}")
    public MockView save(@AuthenticationPrincipal SignedIn me, @PathVariable Long examId, @PathVariable UUID mockId,
                         @RequestBody MockRequest body) {
        Exam exam = owned.exam(me.id(), examId);
        return MockView.from(ReplaySafe.once(
            () -> owned.mock(me.id(), examId, mockId),
            () -> mocks.record(exam, mockId, body)));
    }

    /* newest first */
    @GetMapping("/exams/{examId}/mocks")
    public List<MockView> list(@AuthenticationPrincipal SignedIn me, @PathVariable Long examId) {
        owned.exam(me.id(), examId);
        return mocks.list(examId).stream().map(MockView::from).toList();
    }
}
