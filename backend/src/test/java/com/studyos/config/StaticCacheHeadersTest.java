package com.studyos.config;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;

import com.studyos.AppRoutesController;
import com.studyos.PingController;
import com.studyos.auth.SecurityConfig;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.ZoneOffset;
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.util.Arrays;
import java.util.HexFormat;
import java.util.Set;
import java.util.stream.Collectors;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.WebMvcTest;
import org.springframework.context.annotation.Import;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.web.servlet.MockMvc;

/**
 * The headers each file of the React build goes out with, under the real security rules and Spring
 * Boot's own static-file setup. The build is not in this module (the Docker image copies it in), so
 * src/test/resources/static-build stands in for it, with the same names in the same places.
 *
 * <p>MockMvc records a forward and does not follow it, so a request for / or for an app route is
 * checked in two steps: it forwards to the page, and the page has the page's header.
 */
@WebMvcTest({PingController.class, AppRoutesController.class})
@Import({SecurityConfig.class, StaticCacheConfig.class})
@TestPropertySource(properties = "spring.web.resources.static-locations=classpath:/static-build/")
class StaticCacheHeadersTest {
    static final String SECURITY_DEFAULT = "no-cache, no-store, max-age=0, must-revalidate";

    @Autowired MockMvc mvc;

    private MockHttpServletResponse served(String path) throws Exception {
        return mvc.perform(get(path)).andReturn().getResponse();
    }

    /* the page a request ends at: the response itself, or the one it was forwarded to */
    private MockHttpServletResponse page(String path) throws Exception {
        MockHttpServletResponse response = served(path);
        String forward = response.getForwardedUrl();
        if (forward == null) return response;
        return served(forward.startsWith("/") ? forward : "/" + forward);
    }

    private static Set<String> cacheDirectives(MockHttpServletResponse response) {
        String header = response.getHeader(HttpHeaders.CACHE_CONTROL);
        assertThat(header).as("Cache-Control").isNotNull();
        return Arrays.stream(header.split(",")).map(String::strip).collect(Collectors.toSet());
    }

    @ParameterizedTest
    @ValueSource(strings = {"/assets/index-BVJagvP2.js", "/assets/index-BqcAs2lM.css",
        "/assets/figtree-latin-400-normal-Bh2Kd9Xn.woff2"})
    void aHashedFileMayBeKeptForAYearByAnyCache(String path) throws Exception {
        MockHttpServletResponse response = served(path);

        assertThat(response.getStatus()).isEqualTo(200);
        assertThat(cacheDirectives(response)).containsExactlyInAnyOrder("public", "max-age=31536000", "immutable");
        // the rest of Spring Security's no-store set stays away too
        assertThat(response.getHeader(HttpHeaders.PRAGMA)).isNull();
        assertThat(response.getHeader(HttpHeaders.EXPIRES)).isNull();
    }

    @Test
    void aHashedFileCarriesNoVisitorsToken() throws Exception {
        MockHttpServletResponse response = served("/assets/index-BVJagvP2.js");

        assertThat(response.getStatus()).isEqualTo(200);
        assertThat(response.getCookie("XSRF-TOKEN")).isNull();
        assertThat(response.getHeader(HttpHeaders.SET_COOKIE)).isNull();
    }

    @Test
    void aHashedFileThatIsNotThereIsA404NoCacheMayKeep() throws Exception {
        MockHttpServletResponse response = served("/assets/index-0ldBu1ld.js");

        assertThat(response.getStatus()).isEqualTo(404);
        assertThat(response.getHeader(HttpHeaders.CACHE_CONTROL)).isEqualTo(SECURITY_DEFAULT);
    }

    @Test
    void thePageIsAskedForEachTime() throws Exception {
        MockHttpServletResponse response = served("/index.html");

        assertThat(response.getStatus()).isEqualTo(200);
        assertThat(response.getContentAsString()).contains("<div id=\"root\">");
        assertThat(response.getHeader(HttpHeaders.CACHE_CONTROL)).isEqualTo("no-cache");
        // the page is the first thing a browser asks for, so it still plants the token for the first write
        assertThat(response.getCookie("XSRF-TOKEN")).isNotNull();
    }

    @ParameterizedTest
    @ValueSource(strings = {"/", "/courses/3/study", "/courses/3/bank/12", "/eval"})
    void theRootAndTheAppsRoutesEndAtThePageAndItsHeader(String path) throws Exception {
        assertThat(served(path).getForwardedUrl()).isIn("index.html", "/index.html");

        MockHttpServletResponse response = page(path);
        assertThat(response.getStatus()).isEqualTo(200);
        assertThat(response.getContentAsString()).contains("<div id=\"root\">");
        assertThat(response.getHeader(HttpHeaders.CACHE_CONTROL)).isEqualTo("no-cache");
    }

    // ---- whether the browser's copy is still good ------------------------------------------------

    private static String sha256(byte[] content) throws Exception {
        return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(content));
    }

    @ParameterizedTest
    @ValueSource(strings = {"/index.html", "/sw.js", "/manifest.webmanifest"})
    void aFileAskedForEachTimeIsCheckedByItsContentsAndNeverByItsDate(String path) throws Exception {
        MockHttpServletResponse response = served(path);

        assertThat(response.getStatus()).isEqualTo(200);
        // the date is the jar's build time, which says nothing about which build the browser has
        assertThat(response.getHeader(HttpHeaders.LAST_MODIFIED)).isNull();
        assertThat(response.getHeader(HttpHeaders.ETAG))
            .isEqualTo('"' + sha256(response.getContentAsByteArray()) + '"');
    }

    @ParameterizedTest
    @ValueSource(strings = {"/index.html", "/sw.js", "/manifest.webmanifest"})
    void aCopyKeptFromANewerBuildIsNotMistakenForThisOne(String path) throws Exception {
        // A browser kept the file from a build made tomorrow, and the host went back to this older one.
        // Asked "changed since tomorrow?", a server that goes by dates says no and the browser keeps
        // a page whose scripts this build does not have.
        String tomorrow = DateTimeFormatter.RFC_1123_DATE_TIME.format(ZonedDateTime.now(ZoneOffset.UTC).plusDays(1));

        MockHttpServletResponse again = mvc.perform(get(path).header(HttpHeaders.IF_MODIFIED_SINCE, tomorrow))
            .andReturn().getResponse();

        assertThat(again.getStatus()).isEqualTo(200);
        assertThat(again.getContentAsByteArray()).isNotEmpty();
    }

    @Test
    void aCopyOfDifferentContentsIsSentAgainWhole() throws Exception {
        String otherBuild = '"' + sha256("another build's page".getBytes(StandardCharsets.UTF_8)) + '"';

        MockHttpServletResponse again = mvc.perform(get("/index.html").header(HttpHeaders.IF_NONE_MATCH, otherBuild))
            .andReturn().getResponse();

        assertThat(again.getStatus()).isEqualTo(200);
        assertThat(again.getContentAsString()).contains("<div id=\"root\">");
        assertThat(again.getHeader(HttpHeaders.CACHE_CONTROL)).isEqualTo("no-cache");
    }

    @ParameterizedTest
    @ValueSource(strings = {"/index.html", "/sw.js", "/manifest.webmanifest"})
    void aFileTheBrowserAlreadyHasIsA304WithNoBody(String path) throws Exception {
        String tag = served(path).getHeader(HttpHeaders.ETAG);

        MockHttpServletResponse again = mvc.perform(get(path).header(HttpHeaders.IF_NONE_MATCH, tag))
            .andReturn().getResponse();

        assertThat(again.getStatus()).isEqualTo(304);
        assertThat(again.getContentAsByteArray()).isEmpty();
        // nothing that would tell the browser to throw its copy away
        assertThat(again.getHeader(HttpHeaders.CACHE_CONTROL)).isNull();
    }

    @Test
    void theRootAndTheAppsRoutesAreCheckedTheSameWayAsThePage() throws Exception {
        String tag = served("/index.html").getHeader(HttpHeaders.ETAG);

        assertThat(page("/").getHeader(HttpHeaders.ETAG)).isEqualTo(tag);
        assertThat(page("/courses/3/study").getHeader(HttpHeaders.ETAG)).isEqualTo(tag);
        assertThat(page("/").getHeader(HttpHeaders.LAST_MODIFIED)).isNull();
    }

    @Test
    void aHashedFileKeepsItsDateBecauseItsNameAlreadySaysWhatIsInIt() throws Exception {
        MockHttpServletResponse response = served("/assets/index-BVJagvP2.js");

        assertThat(response.getHeader(HttpHeaders.LAST_MODIFIED)).isNotNull();
        assertThat(response.getHeader(HttpHeaders.ETAG)).isNull();
    }

    @Test
    void theServiceWorkerIsAskedForEachTimeAndIsAScript() throws Exception {
        MockHttpServletResponse response = served("/sw.js");

        assertThat(response.getStatus()).isEqualTo(200);
        assertThat(response.getHeader(HttpHeaders.CACHE_CONTROL)).isEqualTo("no-cache");
        MediaType type = MediaType.parseMediaType(response.getContentType());
        assertThat(type.getSubtype()).isEqualTo("javascript");
        assertThat(type.getType()).isIn("text", "application");
    }

    @Test
    void theManifestIsAskedForEachTimeAndIsNamedAsOne() throws Exception {
        MockHttpServletResponse response = served("/manifest.webmanifest");

        assertThat(response.getStatus()).isEqualTo(200);
        assertThat(response.getHeader(HttpHeaders.CACHE_CONTROL)).isEqualTo("no-cache");
        assertThat(MediaType.parseMediaType(response.getContentType()).isCompatibleWith(
            MediaType.parseMediaType("application/manifest+json"))).isTrue();
    }

    @ParameterizedTest
    @ValueSource(strings = {"/icon-192.png", "/apple-touch-icon.png", "/favicon.svg"})
    void anIconMayBeADayOldInTheVisitorsOwnBrowser(String path) throws Exception {
        MockHttpServletResponse response = served(path);

        assertThat(response.getStatus()).isEqualTo(200);
        assertThat(cacheDirectives(response)).containsExactlyInAnyOrder("max-age=86400", "private");
        // the token it plants is why no cache between the server and the browser may keep it
        assertThat(response.getCookie("XSRF-TOKEN")).isNotNull();
    }

    @Test
    void anyOtherFileKeepsTheNoStoreDefault() throws Exception {
        MockHttpServletResponse response = served("/notes.txt");

        assertThat(response.getStatus()).isEqualTo(200);
        assertThat(response.getHeader(HttpHeaders.CACHE_CONTROL)).isEqualTo(SECURITY_DEFAULT);
    }

    @Test
    void anApiAnswerIsStillNeverStored() throws Exception {
        MockHttpServletResponse ping = served("/api/ping");
        assertThat(ping.getStatus()).isEqualTo(200);
        assertThat(ping.getHeader(HttpHeaders.CACHE_CONTROL)).isEqualTo(SECURITY_DEFAULT);
        assertThat(ping.getCookie("XSRF-TOKEN")).isNotNull();

        // signed out, and a path under /api that ends like a script: still the API's rules, not a file's
        MockHttpServletResponse refused = served("/api/courses/overview.js");
        assertThat(refused.getStatus()).isEqualTo(401);
        assertThat(refused.getHeader(HttpHeaders.CACHE_CONTROL)).isEqualTo(SECURITY_DEFAULT);
    }
}
