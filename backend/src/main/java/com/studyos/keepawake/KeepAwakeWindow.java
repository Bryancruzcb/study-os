package com.studyos.keepawake;

import java.time.DateTimeException;
import java.time.Instant;
import java.time.LocalTime;
import java.time.ZoneId;

/**
 * The part of each day the server keeps itself awake, as two times on the wall clock of one zone.
 * The start is inside and the end is not, so 07:00-01:00 holds 07:00:00 and 00:59:59 but not
 * 01:00:00. An end earlier than the start runs through midnight. Equal ends hold nothing: that is
 * the window to set when keep-awake should be off. An end of 24:00 is the end of the day, so
 * 00:00-24:00 holds every moment: that is the window to set when the server should never sleep.
 *
 * <p>It is read on the wall clock, so on the two days a year the clocks change the window is an
 * hour shorter or longer.
 */
public record KeepAwakeWindow(LocalTime from, LocalTime to) {
    // LocalTime stops a moment short of 24:00, so its last value stands for the end of the day
    static final LocalTime END_OF_DAY = LocalTime.MAX;

    /**
     * Reads "07:00-01:00", and "24:00" as an end. Anything else is refused, with the text that was
     * given.
     */
    public static KeepAwakeWindow parse(String text) {
        String[] ends = text == null ? new String[0] : text.strip().split("-", -1);
        if (ends.length != 2) throw unreadable(text);
        try {
            String end = ends[1].strip();
            return new KeepAwakeWindow(LocalTime.parse(ends[0].strip()),
                end.equals("24:00") ? END_OF_DAY : LocalTime.parse(end));
        } catch (DateTimeException e) {
            throw unreadable(text);
        }
    }

    public boolean contains(Instant at, ZoneId zone) {
        LocalTime time = at.atZone(zone).toLocalTime();
        if (from.equals(to)) return false;
        boolean afterStart = !time.isBefore(from);
        boolean beforeEnd = to.equals(END_OF_DAY) || time.isBefore(to);
        // one stretch inside a day, or two when it runs through midnight: late evening and early morning
        return from.isBefore(to) ? afterStart && beforeEnd : afterStart || beforeEnd;
    }

    private static IllegalArgumentException unreadable(String text) {
        return new IllegalArgumentException(
            "app.keep-awake.window must be two times such as 07:00-01:00 but was " + text);
    }
}
