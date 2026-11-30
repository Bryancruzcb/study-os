package com.studyos.config;

import java.time.Clock;
import java.time.DateTimeException;
import java.time.ZoneId;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/**
 * The one clock every "today" is read from: what is due, whether an exam has passed, the day a plan was
 * made. A host runs in UTC, where the day turns over in the afternoon for a student in California, so
 * app.zone says whose day it is. Left blank, it is the machine's own zone, which is right on a laptop.
 */
@Configuration
public class ClockConfig {
    @Bean
    public Clock clock(@Value("${app.zone:}") String zone) {
        return clockIn(zone);
    }

    /** The real time on the wall clock of the named zone, or of the system's when none is named. */
    static Clock clockIn(String zone) {
        if (zone == null || zone.isBlank()) return Clock.systemDefaultZone();
        try {
            return Clock.system(ZoneId.of(zone.strip()));
        } catch (DateTimeException e) {
            // a mistyped zone stops the start with the reason, the same as the keep-awake settings do
            throw new IllegalArgumentException("app.zone must be a zone such as America/Los_Angeles but was " + zone);
        }
    }
}
