package com.studyos.domain;

import com.fasterxml.jackson.annotation.JsonIgnore;
import jakarta.persistence.*;
import java.time.Instant;
import java.util.UUID;
import org.springframework.data.domain.Persistable;

/**
 * One timed mock exam the student finished, for one exam. The browser sits and marks the whole mock
 * and saves it once, under an id it chose, so a save that is sent twice finds the first copy. A mock
 * records no study attempt and moves no review date; its answers feed the readiness figure only.
 */
@Entity
@Table(name = "mock_exam")
public class MockExam implements Persistable<UUID> {
    @Id
    public UUID id;
    @ManyToOne(optional = false)
    @JsonIgnore
    public Exam exam;
    @Column(nullable = false)
    public Instant startedAt;
    // never later than the server's clock when the mock arrived
    @Column(nullable = false)
    public Instant finishedAt;
    // the time limit the student set, not the time used
    public int minutes;
    public int total;
    public int correct;
    @Column(nullable = false)
    public Instant createdAt;

    // The id is set before the row exists, so Spring Data cannot tell a new mock from a saved one by
    // looking at it and would read the row first and merge. This says a mock built in code is new, so
    // save() inserts, and a second copy of the same id is refused by the primary key.
    @Transient
    private boolean stored;

    @Override
    @JsonIgnore
    public UUID getId() {
        return id;
    }

    @Override
    @JsonIgnore
    public boolean isNew() {
        return !stored;
    }

    @PostLoad
    @PostPersist
    void markStored() {
        stored = true;
    }
}
