package com.studyos.config;

import static org.assertj.core.api.Assertions.assertThat;

import com.zaxxer.hikari.HikariDataSource;
import org.junit.jupiter.api.Test;
import org.springframework.boot.autoconfigure.AutoConfigurations;
import org.springframework.boot.autoconfigure.jdbc.DataSourceAutoConfiguration;
import org.springframework.boot.autoconfigure.session.JdbcSessionProperties;
import org.springframework.boot.context.properties.bind.Binder;
import org.springframework.boot.test.context.ConfigDataApplicationContextInitializer;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.scheduling.support.CronExpression;

/**
 * The settings that let the hosted database go to sleep, read from the real application.yml. A
 * misspelt key under spring.datasource.hikari is ignored without a word, so this is the check that
 * each one arrives. The pool opens its first connection only when one is asked for, and nothing
 * here asks, so no database is needed.
 */
class DatabaseIdleSettingsTest {
    private final ApplicationContextRunner start = new ApplicationContextRunner()
        .withInitializer(new ConfigDataApplicationContextInitializer())
        .withConfiguration(AutoConfigurations.of(DataSourceAutoConfiguration.class));

    @Test
    void thePoolIsSmallAndHoldsNoConnectionWhileTheAppIsQuiet() {
        start.run(context -> {
            HikariDataSource pool = context.getBean(HikariDataSource.class);
            assertThat(pool.getMaximumPoolSize()).isEqualTo(5);
            assertThat(pool.getMinimumIdle()).isZero();
            // two minutes: under the five the hosted database waits before it stops
            assertThat(pool.getIdleTimeout()).isEqualTo(120_000);
            // nothing was asked of it, so it never went looking for a database
            assertThat(pool.isRunning()).isFalse();
        });
    }

    @Test
    void expiredSessionsAreSweptOnTheHourNotEveryMinute() {
        start.run(context -> {
            JdbcSessionProperties session = Binder.get(context.getEnvironment())
                .bind("spring.session.jdbc", JdbcSessionProperties.class).get();
            assertThat(session.getCleanupCron()).isEqualTo("0 0 * * * *");
            assertThat(CronExpression.isValidExpression(session.getCleanupCron())).isTrue();
        });
    }
}
