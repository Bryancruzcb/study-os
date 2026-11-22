package com.studyos;

import java.util.Optional;
import java.util.function.Supplier;
import org.springframework.dao.DataIntegrityViolationException;

/**
 * Saves a thing once when the request to save it can arrive twice: a retry after a lost reply, an
 * offline answer sent again, or two copies at the same moment. The browser names the thing with an id
 * of its own, and a unique key on that id in the database is the guard.
 */
public final class ReplaySafe {
    private ReplaySafe() {}

    /**
     * What is saved under the id already, or else the result of writing it. When the write is refused
     * because a second copy got in first, the copy that won is read back and returned, so both callers
     * get the same answer and one row exists.
     *
     * <p>Call this from outside the write's transaction. A refused insert ends its transaction, so the
     * read that follows has to start a new one, and whatever else the write changed is rolled back.
     */
    public static <T> T once(Supplier<Optional<T>> saved, Supplier<T> write) {
        Optional<T> already = saved.get();
        if (already.isPresent()) return already.get();
        try {
            return write.get();
        } catch (DataIntegrityViolationException refused) {
            // not every refusal is a second copy; when nothing is saved under the id, it was something else
            return saved.get().orElseThrow(() -> refused);
        }
    }
}
