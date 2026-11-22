-- A saved mock exam and its answers, and the id a browser gives a study answer so a
-- retried or replayed one is stored once. Every statement can run again on a host that
-- already has its result.

-- The browser picks the id, so saving the same mock twice finds the first copy.
CREATE TABLE IF NOT EXISTS mock_exam (
    id UUID PRIMARY KEY,
    exam_id BIGINT NOT NULL REFERENCES exam (id) ON DELETE CASCADE,
    started_at TIMESTAMP(6) WITH TIME ZONE NOT NULL,
    finished_at TIMESTAMP(6) WITH TIME ZONE NOT NULL,
    minutes INTEGER NOT NULL,
    total INTEGER NOT NULL,
    correct INTEGER NOT NULL,
    created_at TIMESTAMP(6) WITH TIME ZONE NOT NULL
);

-- One row per question in the mock, in exam order. A mock goes with its exam and an
-- answer goes with its mock or its question, so deleting an exam, a lecture or a course
-- needs no step for either table.
CREATE TABLE IF NOT EXISTS mock_answer (
    id BIGSERIAL PRIMARY KEY,
    mock_exam_id UUID NOT NULL REFERENCES mock_exam (id) ON DELETE CASCADE,
    question_id BIGINT NOT NULL REFERENCES question (id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    picked INTEGER,
    answer_text VARCHAR(8000),
    correct BOOLEAN NOT NULL,
    CONSTRAINT uk_mock_answer_position UNIQUE (mock_exam_id, position),
    CONSTRAINT uk_mock_answer_question UNIQUE (mock_exam_id, question_id)
);

-- the two lookups a cascade and the readiness figure make
CREATE INDEX IF NOT EXISTS ix_mock_exam_exam ON mock_exam (exam_id);
CREATE INDEX IF NOT EXISTS ix_mock_answer_question ON mock_answer (question_id);

-- Null on every answer made before this and on any sent without an id. The unique index
-- is what stops two copies of one answer that arrive at the same moment.
ALTER TABLE attempt ADD COLUMN IF NOT EXISTS client_id UUID;
CREATE UNIQUE INDEX IF NOT EXISTS uk_attempt_client_id ON attempt (client_id);
