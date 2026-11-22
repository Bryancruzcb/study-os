package com.studyos.readiness;

import com.studyos.auth.Owned;
import com.studyos.auth.SignedIn;
import java.util.List;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RestController;

@RestController
public class ReadinessController {
    private final ReadinessService readiness;
    private final Owned owned;

    public ReadinessController(ReadinessService readiness, Owned owned) {
        this.readiness = readiness;
        this.owned = owned;
    }

    /* one entry for each exam dated today or later, nearest first; read-only, so it is safe to poll and to cache */
    @GetMapping("/api/courses/{courseId}/readiness")
    public List<Readiness.ExamReadiness> readiness(@AuthenticationPrincipal SignedIn me, @PathVariable Long courseId) {
        owned.course(me.id(), courseId);
        return readiness.forCourse(courseId);
    }
}
