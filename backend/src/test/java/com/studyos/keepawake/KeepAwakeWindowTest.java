package com.studyos.keepawake;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalTime;
import java.time.ZoneId;
import java.time.ZoneOffset;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.NullSource;
import org.junit.jupiter.params.provider.ValueSource;

class KeepAwakeWindowTest {
    static final ZoneId LOS_ANGELES = ZoneId.of("America/Los_Angeles");

    private static Instant at(String time, ZoneId zone) {
        return LocalDate.of(2026, 11, 21).atTime(LocalTime.parse(time)).atZone(zone).toInstant();
    }

    @ParameterizedTest
    @CsvSource({
        "08:59:59, false",
        "09:00:00, true",
        "09:00:01, true",
        "12:30:00, true",
        "16:59:59, true",
        "17:00:00, false",
        "17:00:01, false",
        "00:00:00, false",
        "23:59:59, false",
    })
    void theStartIsInsideAndTheEndIsNot(String time, boolean inside) {
        KeepAwakeWindow office = KeepAwakeWindow.parse("09:00-17:00");
        assertThat(office.contains(at(time, ZoneOffset.UTC), ZoneOffset.UTC)).isEqualTo(inside);
    }

    @ParameterizedTest
    @CsvSource({
        "06:59:59, false",
        "07:00:00, true",
        "15:00:00, true",
        "23:59:59, true",
        "00:00:00, true",
        "00:59:59, true",
        "01:00:00, false",
        "03:30:00, false",
    })
    void aWindowThatEndsBeforeItStartsRunsThroughMidnight(String time, boolean inside) {
        KeepAwakeWindow hosted = KeepAwakeWindow.parse("07:00-01:00");
        assertThat(hosted.contains(at(time, ZoneOffset.UTC), ZoneOffset.UTC)).isEqualTo(inside);
    }

    @ParameterizedTest
    @ValueSource(strings = {"00:00:00", "06:59:59", "07:00:00", "07:00:01", "12:00:00", "23:59:59"})
    void equalEndsHoldNothing(String time) {
        KeepAwakeWindow off = KeepAwakeWindow.parse("07:00-07:00");
        assertThat(off.contains(at(time, ZoneOffset.UTC), ZoneOffset.UTC)).isFalse();
    }

    @Test
    void aWindowFromMidnightToTheLastMinuteLeavesOutOnlyThatMinute() {
        KeepAwakeWindow allDay = KeepAwakeWindow.parse("00:00-23:59");
        assertThat(allDay.contains(at("00:00:00", ZoneOffset.UTC), ZoneOffset.UTC)).isTrue();
        assertThat(allDay.contains(at("23:58:59", ZoneOffset.UTC), ZoneOffset.UTC)).isTrue();
        assertThat(allDay.contains(at("23:59:00", ZoneOffset.UTC), ZoneOffset.UTC)).isFalse();
    }

    // ---- all day ----------------------------------------------------------------------------------

    @ParameterizedTest
    @ValueSource(strings = {"00:00:00", "00:00:01", "06:59:59", "12:00:00", "23:59:00", "23:59:59"})
    void midnightToTwentyFourHoursHoldsTheWholeDay(String time) {
        KeepAwakeWindow allDay = KeepAwakeWindow.parse("00:00-24:00");
        assertThat(allDay.contains(at(time, ZoneOffset.UTC), ZoneOffset.UTC)).isTrue();
        assertThat(allDay.contains(at(time, LOS_ANGELES), LOS_ANGELES)).isTrue();
    }

    @Test
    void allDayLeavesOutNotEvenTheLastInstantBeforeMidnight() {
        KeepAwakeWindow allDay = KeepAwakeWindow.parse("00:00-24:00");
        Instant lastInstant = LocalDate.of(2026, 11, 21).atTime(LocalTime.MAX).toInstant(ZoneOffset.UTC);
        assertThat(allDay.contains(lastInstant, ZoneOffset.UTC)).isTrue();
        assertThat(allDay.contains(lastInstant.plusNanos(1), ZoneOffset.UTC)).isTrue();
    }

    @Test
    void allDayIsNotTheOffSwitch() {
        // equal ends hold nothing, so the whole day has to be written with 24:00 as its end
        assertThat(KeepAwakeWindow.parse("00:00-24:00")).isNotEqualTo(KeepAwakeWindow.parse("00:00-00:00"));
        assertThat(KeepAwakeWindow.parse("00:00-00:00").contains(at("12:00:00", ZoneOffset.UTC), ZoneOffset.UTC))
            .isFalse();
    }

    @ParameterizedTest
    @CsvSource({
        "06:59:59, false",
        "07:00:00, true",
        "23:59:59, true",
        "00:00:00, false",
    })
    void anEndOfTwentyFourHoursIsTheEndOfTheDay(String time, boolean inside) {
        KeepAwakeWindow untilMidnight = KeepAwakeWindow.parse("07:00-24:00");
        assertThat(untilMidnight.contains(at(time, ZoneOffset.UTC), ZoneOffset.UTC)).isEqualTo(inside);
        // the same hours as an end of 00:00, which already ran to midnight
        assertThat(KeepAwakeWindow.parse("07:00-00:00").contains(at(time, ZoneOffset.UTC), ZoneOffset.UTC))
            .isEqualTo(inside);
    }

    @Test
    void theTimeIsReadOnTheZonesClockNotTheServers() {
        KeepAwakeWindow hosted = KeepAwakeWindow.parse("07:00-01:00");
        // half past one in the morning in Los Angeles is half past nine in the morning in UTC
        Instant instant = at("01:30:00", LOS_ANGELES);
        assertThat(hosted.contains(instant, LOS_ANGELES)).isFalse();
        assertThat(hosted.contains(instant, ZoneOffset.UTC)).isTrue();
    }

    @Test
    void summerAndWinterKeepTheSameHoursOnTheWall() {
        KeepAwakeWindow hosted = KeepAwakeWindow.parse("07:00-01:00");
        Instant julyMorning = LocalDate.of(2026, 7, 1).atTime(7, 0).atZone(LOS_ANGELES).toInstant();
        Instant januaryMorning = LocalDate.of(2026, 1, 15).atTime(7, 0).atZone(LOS_ANGELES).toInstant();
        assertThat(hosted.contains(julyMorning, LOS_ANGELES)).isTrue();
        assertThat(hosted.contains(januaryMorning, LOS_ANGELES)).isTrue();
        assertThat(hosted.contains(julyMorning.minusSeconds(1), LOS_ANGELES)).isFalse();
        assertThat(hosted.contains(januaryMorning.minusSeconds(1), LOS_ANGELES)).isFalse();
    }

    @Test
    void theTextIsTwoTimesWithADashBetween() {
        assertThat(KeepAwakeWindow.parse("07:00-01:00"))
            .isEqualTo(new KeepAwakeWindow(LocalTime.of(7, 0), LocalTime.of(1, 0)));
        assertThat(KeepAwakeWindow.parse(" 07:00 - 01:00 "))
            .isEqualTo(new KeepAwakeWindow(LocalTime.of(7, 0), LocalTime.of(1, 0)));
        assertThat(KeepAwakeWindow.parse("06:30:15-22:45"))
            .isEqualTo(new KeepAwakeWindow(LocalTime.of(6, 30, 15), LocalTime.of(22, 45)));
    }

    @ParameterizedTest
    @NullSource
    @ValueSource(strings = {"", "  ", "07:00", "07:00-", "-01:00", "07:00-01:00-03:00", "7-1", "24:00-07:00",
        "24:00-24:00", "07:00-24:01", "07:00-25:00", "07:60-01:00", "morning-night", "07:00 to 01:00"})
    void anythingElseIsRefusedWithTheTextThatWasGiven(String text) {
        assertThatThrownBy(() -> KeepAwakeWindow.parse(text))
            .isInstanceOf(IllegalArgumentException.class)
            .hasMessage("app.keep-awake.window must be two times such as 07:00-01:00 but was " + text);
    }
}
