package com.studyos.keepawake;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;

import com.studyos.config.AppKeepAwakeProps;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.URI;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.scheduling.config.IntervalTask;
import org.springframework.scheduling.config.ScheduledTaskRegistrar;

@ExtendWith(OutputCaptureExtension.class)
class KeepAwakeTest {
    static final ZoneId LOS_ANGELES = ZoneId.of("America/Los_Angeles");
    // 20:00 in Los Angeles: inside 07:00-01:00
    static final Clock EVENING = Clock.fixed(Instant.parse("2026-11-22T04:00:00Z"), ZoneOffset.UTC);
    // 03:00 in Los Angeles: outside it
    static final Clock SMALL_HOURS = Clock.fixed(Instant.parse("2026-11-22T11:00:00Z"), ZoneOffset.UTC);

    /** Stands in for the network: remembers what was asked, and answers or fails as told. */
    static final class Recorded implements KeepAwake.Caller {
        final List<URI> asked = new ArrayList<>();
        int status = 200;
        IOException failure;

        @Override
        public int get(URI address) throws IOException {
            asked.add(address);
            if (failure != null) throw failure;
            return status;
        }
    }

    private static AppKeepAwakeProps props(String url) {
        return new AppKeepAwakeProps(url, "07:00-01:00", LOS_ANGELES, Duration.ofMinutes(10));
    }

    private static long keepAwakeLines(CapturedOutput output) {
        return output.getAll().lines().filter(line -> line.contains("keep-awake")).count();
    }

    @Test
    void withNoAddressNothingIsScheduledAndNothingIsAsked() {
        Recorded network = new Recorded();
        for (String blank : new String[] {"", "   ", null}) {
            KeepAwake keepAwake = new KeepAwake(props(blank), EVENING, network);
            ScheduledTaskRegistrar tasks = new ScheduledTaskRegistrar();

            keepAwake.configureTasks(tasks);
            keepAwake.ping();

            assertThat(tasks.hasTasks()).isFalse();
        }
        assertThat(network.asked).isEmpty();
    }

    @Test
    void withAnAddressOneTaskRunsEveryTurnAndWaitsATurnFirst() {
        KeepAwake keepAwake = new KeepAwake(props("https://study.example"), EVENING, new Recorded());
        ScheduledTaskRegistrar tasks = new ScheduledTaskRegistrar();

        keepAwake.configureTasks(tasks);

        assertThat(tasks.getFixedDelayTaskList()).hasSize(1);
        IntervalTask task = tasks.getFixedDelayTaskList().get(0);
        assertThat(task.getIntervalDuration()).isEqualTo(Duration.ofMinutes(10));
        assertThat(task.getInitialDelayDuration()).isEqualTo(Duration.ofMinutes(10));
        assertThat(tasks.getCronTaskList()).isEmpty();
        assertThat(tasks.getFixedRateTaskList()).isEmpty();
    }

    @Test
    void insideTheHoursItAsksForItsOwnPing(CapturedOutput output) {
        Recorded network = new Recorded();
        new KeepAwake(props("https://study.example"), EVENING, network).ping();

        assertThat(network.asked).containsExactly(URI.create("https://study.example/api/ping"));
        assertThat(keepAwakeLines(output)).isZero();
    }

    @Test
    void aSlashAfterTheAddressDoesNotDoubleUp() {
        Recorded network = new Recorded();
        new KeepAwake(props("https://study.example/"), EVENING, network).ping();

        assertThat(network.asked).containsExactly(URI.create("https://study.example/api/ping"));
    }

    @Test
    void outsideTheHoursNothingIsAsked() {
        Recorded network = new Recorded();
        new KeepAwake(props("https://study.example"), SMALL_HOURS, network).ping();

        assertThat(network.asked).isEmpty();
    }

    @Test
    void aWindowWithEqualEndsAsksNothingAtAnyHour() {
        Recorded network = new Recorded();
        AppKeepAwakeProps off = new AppKeepAwakeProps("https://study.example", "00:00-00:00", LOS_ANGELES,
            Duration.ofMinutes(10));
        new KeepAwake(off, EVENING, network).ping();
        new KeepAwake(off, SMALL_HOURS, network).ping();

        assertThat(network.asked).isEmpty();
    }

    @Test
    void aRequestThatFailsIsOneLineInTheLogAndNothingIsThrown(CapturedOutput output) {
        Recorded network = new Recorded();
        network.failure = new IOException("connection reset");
        KeepAwake keepAwake = new KeepAwake(props("https://study.example"), EVENING, network);

        assertThatCode(keepAwake::ping).doesNotThrowAnyException();

        assertThat(keepAwakeLines(output)).isEqualTo(1);
        assertThat(output.getAll())
            .contains("keep-awake: https://study.example/api/ping did not answer: java.io.IOException: connection reset")
            // the reason, not a stack trace
            .doesNotContain("\tat ");
    }

    @Test
    void anAnswerThatIsNotASuccessIsOneLineInTheLog(CapturedOutput output) {
        Recorded network = new Recorded();
        network.status = 503;
        KeepAwake keepAwake = new KeepAwake(props("https://study.example"), EVENING, network);

        assertThatCode(keepAwake::ping).doesNotThrowAnyException();

        assertThat(keepAwakeLines(output)).isEqualTo(1);
        assertThat(output.getAll()).contains("keep-awake: https://study.example/api/ping answered 503");
    }

    @Test
    void anAddressThatIsNotOneIsOneLineInTheLogAndNothingIsAsked(CapturedOutput output) {
        Recorded network = new Recorded();
        KeepAwake keepAwake = new KeepAwake(props("https://study example"), EVENING, network);

        assertThatCode(keepAwake::ping).doesNotThrowAnyException();

        assertThat(network.asked).isEmpty();
        assertThat(keepAwakeLines(output)).isEqualTo(1);
    }

    @Test
    void anInterruptedRequestLeavesTheThreadMarkedSoItCanStop() {
        KeepAwake keepAwake = new KeepAwake(props("https://study.example"), EVENING, address -> {
            throw new InterruptedException();
        });

        assertThatCode(keepAwake::ping).doesNotThrowAnyException();

        // interrupted() also clears the mark, so it does not leak into the next test
        assertThat(Thread.interrupted()).isTrue();
    }

    // ---- the real request, against a server on this machine --------------------------------------

    @Test
    void theRealRequestIsAGetOfTheServersOwnPing() throws Exception {
        List<String> seen = new ArrayList<>();
        HttpServer server = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
        server.createContext("/", exchange -> {
            seen.add(exchange.getRequestMethod() + " " + exchange.getRequestURI());
            exchange.sendResponseHeaders(200, -1);
            exchange.close();
        });
        server.start();
        try {
            String url = "http://127.0.0.1:" + server.getAddress().getPort();
            // the component Spring builds, with nothing standing in for the network
            new KeepAwake(props(url), EVENING).ping();
        } finally {
            server.stop(0);
        }
        assertThat(seen).containsExactly("GET /api/ping");
    }

    @Test
    void theRealRequestToAServerThatIsDownIsOneLineInTheLog(CapturedOutput output) throws Exception {
        int closedPort;
        try (ServerSocket socket = new ServerSocket(0, 1, InetAddress.getLoopbackAddress())) {
            closedPort = socket.getLocalPort();
        }
        KeepAwake keepAwake = new KeepAwake(props("http://127.0.0.1:" + closedPort), EVENING);

        assertThatCode(keepAwake::ping).doesNotThrowAnyException();

        assertThat(keepAwakeLines(output)).isEqualTo(1);
        assertThat(output.getAll()).contains("did not answer");
    }
}
