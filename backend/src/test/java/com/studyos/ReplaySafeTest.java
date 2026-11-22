package com.studyos;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.ArrayDeque;
import java.util.Deque;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Supplier;
import org.junit.jupiter.api.Test;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

class ReplaySafeTest {
    /* a lookup that answers in turn with what it is given, the way the row appears between two reads */
    private static Supplier<Optional<String>> lookups(List<Optional<String>> answers) {
        Deque<Optional<String>> left = new ArrayDeque<>(answers);
        return left::removeFirst;
    }

    @Test
    void aNewIdIsWrittenOnceAndTheWriteIsWhatComesBack() {
        AtomicInteger writes = new AtomicInteger();

        String result = ReplaySafe.once(lookups(List.of(Optional.empty())), () -> {
            writes.incrementAndGet();
            return "written";
        });

        assertThat(result).isEqualTo("written");
        assertThat(writes).hasValue(1);
    }

    @Test
    void anIdAlreadySavedComesBackAndNothingIsWritten() {
        AtomicInteger writes = new AtomicInteger();

        String result = ReplaySafe.once(lookups(List.of(Optional.of("saved"))), () -> {
            writes.incrementAndGet();
            return "written";
        });

        assertThat(result).isEqualTo("saved");
        assertThat(writes).hasValue(0);
    }

    @Test
    void aWriteRefusedBecauseASecondCopyGotInFirstReturnsTheCopyThatWon() {
        // not there on the first look, there on the second: the other request saved it in between
        String result = ReplaySafe.once(lookups(List.of(Optional.empty(), Optional.of("the winner"))), () -> {
            throw new DataIntegrityViolationException("duplicate key value violates unique constraint");
        });

        assertThat(result).isEqualTo("the winner");
    }

    @Test
    void aRefusalThatIsNotASecondCopyIsNotSwallowed() {
        DataIntegrityViolationException refusal = new DataIntegrityViolationException("null value in column");

        assertThatThrownBy(() -> ReplaySafe.once(lookups(List.of(Optional.empty(), Optional.empty())), () -> {
            throw refusal;
        })).isSameAs(refusal);
    }

    @Test
    void anyOtherFailureOfTheWriteGoesStraightToTheCaller() {
        assertThatThrownBy(() -> ReplaySafe.<String>once(lookups(List.of(Optional.empty())), () -> {
            throw new IllegalStateException("not a refusal by the database");
        })).isInstanceOf(IllegalStateException.class);
    }

    @Test
    void aLookupThatTurnsTheCallerAwayStopsTheWrite() {
        AtomicInteger writes = new AtomicInteger();

        // the id belongs to someone else: the lookup says 404 and no write is tried
        assertThatThrownBy(() -> ReplaySafe.once(() -> {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND);
        }, () -> {
            writes.incrementAndGet();
            return "written";
        })).isInstanceOf(ResponseStatusException.class);
        assertThat(writes).hasValue(0);
    }
}
