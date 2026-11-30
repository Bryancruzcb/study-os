package com.studyos.config;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.NullSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.boot.test.context.ConfigDataApplicationContextInitializer;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;

class ClockConfigTest {
    static final ZoneId LOS_ANGELES = ZoneId.of("America/Los_Angeles");

    @Test
    void theClockIsOnTheZoneThatWasSet() {
        assertThat(ClockConfig.clockIn("America/Los_Angeles").getZone()).isEqualTo(LOS_ANGELES);
        assertThat(ClockConfig.clockIn(" America/Los_Angeles ").getZone()).isEqualTo(LOS_ANGELES);
        assertThat(ClockConfig.clockIn("UTC").getZone()).isEqualTo(ZoneId.of("UTC"));
    }

    @ParameterizedTest
    @NullSource
    @ValueSource(strings = {"", "   "})
    void withNoZoneSetItIsTheSystemsAsItAlwaysWas(String unset) {
        assertThat(ClockConfig.clockIn(unset).getZone()).isEqualTo(ZoneId.systemDefault());
    }

    @Test
    void itIsTheRealTimeWhateverTheZone() {
        Instant before = Instant.now();
        Instant read = ClockConfig.clockIn("America/Los_Angeles").instant();
        assertThat(read).isBetween(before, Instant.now());
    }

    @Test
    void anExamAtSevenInTheEveningIsStillTodayOnThePacificClock() {
        // 03:00 UTC on the 11th is 7 pm on the 10th in Los Angeles: the exam's own day has not ended there
        Instant examEvening = Instant.parse("2026-12-11T03:00:00Z");
        Clock pacific = Clock.fixed(examEvening, ClockConfig.clockIn("America/Los_Angeles").getZone());
        Clock utc = Clock.fixed(examEvening, ClockConfig.clockIn("UTC").getZone());

        assertThat(LocalDate.now(pacific)).isEqualTo(LocalDate.of(2026, 12, 10));
        assertThat(LocalDate.now(utc)).isEqualTo(LocalDate.of(2026, 12, 11));
    }

    @ParameterizedTest
    @ValueSource(strings = {"Pacific", "America/Los Angeles", "PST8", "+25:00"})
    void aZoneThatDoesNotExistStopsTheStartWithTheReason(String mistyped) {
        assertThatThrownBy(() -> ClockConfig.clockIn(mistyped))
            .isInstanceOf(IllegalArgumentException.class)
            .hasMessage("app.zone must be a zone such as America/Los_Angeles but was " + mistyped);
    }

    // ---- what application.yml gives it -----------------------------------------------------------

    // the real application.yml, read the way a start reads it
    private final ApplicationContextRunner start = new ApplicationContextRunner()
        .withInitializer(new ConfigDataApplicationContextInitializer())
        .withUserConfiguration(ClockConfig.class);

    @Test
    void theZoneComesFromAppZoneInTheEnvironment() {
        start.withPropertyValues("APP_ZONE=America/Los_Angeles").run(context ->
            assertThat(context.getBean(Clock.class).getZone()).isEqualTo(LOS_ANGELES));
    }

    @Test
    void withAppZoneUnsetOrBlankTheBeanIsOnTheSystemZone() {
        // set blank first, so a machine that happens to have the variable cannot change what this sees
        start.withPropertyValues("APP_ZONE=").run(context ->
            assertThat(context.getBean(Clock.class).getZone()).isEqualTo(ZoneId.systemDefault()));
    }

    @Test
    void aMistypedAppZoneStopsTheStart() {
        start.withPropertyValues("APP_ZONE=Pacific").run(context ->
            assertThat(context).getFailure().rootCause()
                .hasMessage("app.zone must be a zone such as America/Los_Angeles but was Pacific"));
    }
}
