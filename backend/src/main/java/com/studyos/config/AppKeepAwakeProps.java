package com.studyos.config;

import com.studyos.keepawake.KeepAwakeWindow;
import java.time.Duration;
import java.time.ZoneId;
import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * Keep-awake: inside {@code window}, read on the clock of {@code zone}, the server asks for its own
 * public address every {@code every}, so the free host never counts it as idle. {@code url} is that
 * address. It is blank on a machine with no public address, and blank means keep-awake is off.
 */
@ConfigurationProperties(prefix = "app.keep-awake")
public record AppKeepAwakeProps(String url, String window, ZoneId zone, Duration every) {
    public AppKeepAwakeProps {
        url = url == null ? "" : url.strip().replaceAll("/+$", "");
        // a mistyped window stops the start with the reason, the same as the study settings do
        KeepAwakeWindow.parse(window);
        if (zone == null) {
            throw new IllegalArgumentException("app.keep-awake.zone must be a zone such as America/Los_Angeles");
        }
        // zero would ask without a pause
        if (every == null || every.isZero() || every.isNegative()) {
            throw new IllegalArgumentException("app.keep-awake.every must be longer than zero but was " + every);
        }
    }

    public boolean on() {
        return !url.isBlank();
    }

    public KeepAwakeWindow hours() {
        return KeepAwakeWindow.parse(window);
    }
}
