package com.studyos.keepawake;

import com.studyos.config.AppKeepAwakeProps;
import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Clock;
import java.time.Duration;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.scheduling.annotation.SchedulingConfigurer;
import org.springframework.scheduling.config.FixedDelayTask;
import org.springframework.scheduling.config.ScheduledTaskRegistrar;
import org.springframework.stereotype.Component;

/**
 * The free host stops a service that has had no request for 15 minutes, and the next visitor then
 * waits a minute and a half for it to start. Inside the configured hours this asks for the server's
 * own /api/ping through its public address, which the host counts as a visit. The ping touches no
 * database, so the database can still go to sleep.
 *
 * <p>With no public address there is nothing to schedule: on a laptop and in the tests this never
 * runs. A failed request is one line in the log and the next turn tries again.
 */
@Component
public class KeepAwake implements SchedulingConfigurer {
    private static final Logger log = LoggerFactory.getLogger(KeepAwake.class);
    // the request waits behind nothing else, but a hung one must not hold the scheduler's only thread
    static final Duration TIMEOUT = Duration.ofSeconds(10);

    /** A GET that answers with the status code. A test stands in for the network here. */
    interface Caller {
        int get(URI address) throws IOException, InterruptedException;
    }

    private final AppKeepAwakeProps props;
    private final KeepAwakeWindow window;
    private final Clock clock;
    private final Caller caller;

    @Autowired
    public KeepAwake(AppKeepAwakeProps props, Clock clock) {
        this(props, clock, KeepAwake::get);
    }

    KeepAwake(AppKeepAwakeProps props, Clock clock, Caller caller) {
        this.props = props;
        this.window = props.hours();
        this.clock = clock;
        this.caller = caller;
    }

    @Override
    public void configureTasks(ScheduledTaskRegistrar tasks) {
        if (!props.on()) return;
        // the first request waits a full turn: a server that has just started was just visited
        tasks.addFixedDelayTask(new FixedDelayTask(this::ping, props.every(), props.every()));
        // the window as it was set, so an end of 24:00 reads as 24:00
        log.info("keep-awake: {} every {}, {} {}",
            props.url(), props.every(), props.window().strip(), props.zone());
    }

    /** One turn. Outside the hours, or with no address, it does nothing. It never throws. */
    void ping() {
        if (!props.on() || !window.contains(clock.instant(), props.zone())) return;
        String address = props.url() + "/api/ping";
        try {
            int status = caller.get(URI.create(address));
            if (status < 200 || status > 299) log.warn("keep-awake: {} answered {}", address, status);
        } catch (InterruptedException e) {
            // the app is stopping: keep the flag so the scheduler's thread ends too
            Thread.currentThread().interrupt();
        } catch (Exception e) {
            log.warn("keep-awake: {} did not answer: {}", address, e.toString());
        }
    }

    static int get(URI address) throws IOException, InterruptedException {
        // a client made for the one request and closed after it, so no thread or open connection is
        // held through the ten idle minutes that follow
        try (HttpClient client = HttpClient.newBuilder().connectTimeout(TIMEOUT).build()) {
            HttpRequest request = HttpRequest.newBuilder(address).timeout(TIMEOUT).GET().build();
            return client.send(request, HttpResponse.BodyHandlers.discarding()).statusCode();
        }
    }
}
