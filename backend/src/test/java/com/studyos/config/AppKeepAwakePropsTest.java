package com.studyos.config;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.studyos.keepawake.KeepAwakeWindow;
import java.time.Duration;
import java.time.LocalTime;
import java.time.ZoneId;
import org.junit.jupiter.api.Test;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.boot.test.context.ConfigDataApplicationContextInitializer;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.context.annotation.Configuration;

class AppKeepAwakePropsTest {
    static final ZoneId LOS_ANGELES = ZoneId.of("America/Los_Angeles");
    static final Duration TEN_MINUTES = Duration.ofMinutes(10);

    @Test
    void aBlankAddressMeansOff() {
        assertThat(new AppKeepAwakeProps("", "07:00-01:00", LOS_ANGELES, TEN_MINUTES).on()).isFalse();
        assertThat(new AppKeepAwakeProps("  ", "07:00-01:00", LOS_ANGELES, TEN_MINUTES).on()).isFalse();
        assertThat(new AppKeepAwakeProps(null, "07:00-01:00", LOS_ANGELES, TEN_MINUTES).on()).isFalse();
        assertThat(new AppKeepAwakeProps("https://study.example", "07:00-01:00", LOS_ANGELES, TEN_MINUTES).on())
            .isTrue();
    }

    @Test
    void theAddressLosesItsSpacesAndItsLastSlash() {
        assertThat(new AppKeepAwakeProps(" https://study.example/ ", "07:00-01:00", LOS_ANGELES, TEN_MINUTES).url())
            .isEqualTo("https://study.example");
    }

    @Test
    void theHoursAreTheWindowRead() {
        assertThat(new AppKeepAwakeProps("", "07:00-01:00", LOS_ANGELES, TEN_MINUTES).hours())
            .isEqualTo(new KeepAwakeWindow(LocalTime.of(7, 0), LocalTime.of(1, 0)));
    }

    @Test
    void theWholeDayIsAWindowTheSettingsTake() {
        AppKeepAwakeProps allDay = new AppKeepAwakeProps("https://study.example", "00:00-24:00", LOS_ANGELES, TEN_MINUTES);
        assertThat(allDay.hours()).isEqualTo(KeepAwakeWindow.parse("00:00-24:00"));
    }

    @Test
    void aMistypedSettingStopsTheStartWithTheReason() {
        assertThatThrownBy(() -> new AppKeepAwakeProps("", "7am-1am", LOS_ANGELES, TEN_MINUTES))
            .isInstanceOf(IllegalArgumentException.class)
            .hasMessageContaining("app.keep-awake.window").hasMessageContaining("7am-1am");
        assertThatThrownBy(() -> new AppKeepAwakeProps("", null, LOS_ANGELES, TEN_MINUTES))
            .isInstanceOf(IllegalArgumentException.class)
            .hasMessageContaining("app.keep-awake.window");
        assertThatThrownBy(() -> new AppKeepAwakeProps("", "07:00-01:00", null, TEN_MINUTES))
            .isInstanceOf(IllegalArgumentException.class)
            .hasMessageContaining("app.keep-awake.zone");
        for (Duration never : new Duration[] {null, Duration.ZERO, Duration.ofMinutes(-10)}) {
            assertThatThrownBy(() -> new AppKeepAwakeProps("", "07:00-01:00", LOS_ANGELES, never))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("app.keep-awake.every");
        }
    }

    // ---- what application.yml gives it -----------------------------------------------------------

    @Configuration
    @EnableConfigurationProperties(AppKeepAwakeProps.class)
    static class Bound {}

    // the real application.yml, read the way a start reads it. The two address variables are set
    // blank first, so a machine that happens to have one cannot change what these tests see
    private final ApplicationContextRunner start = new ApplicationContextRunner()
        .withInitializer(new ConfigDataApplicationContextInitializer())
        .withUserConfiguration(Bound.class);

    @Test
    void withNoPublicAddressItIsOffAndTheRestHasItsDefaults() {
        start.withPropertyValues("RENDER_EXTERNAL_URL=", "KEEP_AWAKE_URL=").run(context -> {
            AppKeepAwakeProps props = context.getBean(AppKeepAwakeProps.class);
            assertThat(props.url()).isEmpty();
            assertThat(props.on()).isFalse();
            assertThat(props.hours()).isEqualTo(new KeepAwakeWindow(LocalTime.of(7, 0), LocalTime.of(1, 0)));
            assertThat(props.zone()).isEqualTo(ZoneId.of("UTC"));
            assertThat(props.every()).isEqualTo(TEN_MINUTES);
        });
    }

    @Test
    void theHostsOwnVariableTurnsItOn() {
        start.withPropertyValues("RENDER_EXTERNAL_URL=https://study-os.onrender.com").run(context -> {
            AppKeepAwakeProps props = context.getBean(AppKeepAwakeProps.class);
            assertThat(props.url()).isEqualTo("https://study-os.onrender.com");
            assertThat(props.on()).isTrue();
        });
    }

    @Test
    void anAddressSetByHandWinsOverTheHosts() {
        start.withPropertyValues("RENDER_EXTERNAL_URL=https://study-os.onrender.com",
                "KEEP_AWAKE_URL=https://study.example")
            .run(context -> assertThat(context.getBean(AppKeepAwakeProps.class).url())
                .isEqualTo("https://study.example"));
    }

    @Test
    void theWindowAndTheZoneComeFromTheirVariables() {
        start.withPropertyValues("RENDER_EXTERNAL_URL=", "KEEP_AWAKE_URL=",
                "KEEP_AWAKE_WINDOW=08:30-23:00", "KEEP_AWAKE_ZONE=America/Los_Angeles")
            .run(context -> {
                AppKeepAwakeProps props = context.getBean(AppKeepAwakeProps.class);
                assertThat(props.hours()).isEqualTo(new KeepAwakeWindow(LocalTime.of(8, 30), LocalTime.of(23, 0)));
                assertThat(props.zone()).isEqualTo(LOS_ANGELES);
            });
    }

    @Test
    void aMistypedWindowVariableFailsTheStart() {
        start.withPropertyValues("KEEP_AWAKE_WINDOW=all day").run(context ->
            assertThat(context).hasFailed().getFailure().rootCause()
                .hasMessageContaining("app.keep-awake.window").hasMessageContaining("all day"));
    }
}
