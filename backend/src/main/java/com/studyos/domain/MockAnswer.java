package com.studyos.domain;

import com.fasterxml.jackson.annotation.JsonIgnore;
import jakarta.persistence.*;

/** One question of a saved mock exam: what the student gave and whether it was right. */
@Entity
@Table(name = "mock_answer")
public class MockAnswer {
    @Id @GeneratedValue(strategy = GenerationType.IDENTITY)
    public Long id;
    @ManyToOne(optional = false)
    @JsonIgnore
    public MockExam mockExam;
    @ManyToOne(optional = false)
    @JsonIgnore
    public Question question;
    // where the question sat in the mock, from 0
    public int position;
    public Integer picked;       // MC only, null when left unanswered
    @Column(length = 8000)
    public String answerText;    // short answer only
    // the server's own marking for MC, the student's mark for a short answer
    public boolean correct;
}
