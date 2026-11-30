package com.studyos.config;

import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Duration;
import java.util.Arrays;
import java.util.HexFormat;
import org.springframework.boot.autoconfigure.web.WebProperties;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.io.Resource;
import org.springframework.http.CacheControl;
import org.springframework.http.MediaType;
import org.springframework.web.servlet.config.annotation.ContentNegotiationConfigurer;
import org.springframework.web.servlet.config.annotation.ResourceHandlerRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

/**
 * How long a browser may keep each file of the React build. Without this every file went out with
 * Spring Security's no-store, which it adds to any response that has no cache header of its own, so
 * a returning visitor downloaded the whole page again.
 *
 * <p>A file under /assets has a hash of its contents in its name, so it never changes and may be
 * kept for a year. The page, the service worker and the manifest keep their names from one build
 * to the next, so the browser has to ask each time whether they changed. An icon may be a day old,
 * in the visitor's own browser only: its response still plants that visitor's CSRF token, which
 * a cache shared between visitors must not hand to the next one. (A hashed file plants none, see
 * CsrfCookieFilter.) Any other file keeps the no-store default, and so does every /api answer.
 *
 * <p>"Did it change?" is answered for those three from a hash of the file's contents, never from its
 * date. The date is when the jar was built, and going back to an older build would tell a browser
 * holding a newer page that nothing had changed since. That page names scripts the older build does
 * not have.
 *
 * <p>A request for / or for one of the app's routes is forwarded to /index.html, so it gets the
 * page's header.
 */
@Configuration
public class StaticCacheConfig implements WebMvcConfigurer {
    static final CacheControl HASHED = CacheControl.maxAge(Duration.ofDays(365)).cachePublic().immutable();
    static final CacheControl ASK_EACH_TIME = CacheControl.noCache();
    static final CacheControl ICON = CacheControl.maxAge(Duration.ofDays(1)).cachePrivate();

    private final String[] locations;

    public StaticCacheConfig(WebProperties web) {
        // the same folders Spring Boot serves static files from, so the two cannot come to differ
        this.locations = web.getResources().getStaticLocations();
    }

    @Override
    public void addResourceHandlers(ResourceHandlerRegistry registry) {
        registry.addResourceHandler("/assets/**")
            .addResourceLocations(Arrays.stream(locations).map(folder -> folder + "assets/").toArray(String[]::new))
            .setCacheControl(HASHED);
        // one path segment only, so these never match a hashed file under /assets
        registry.addResourceHandler("/*.html", "/*.js", "/*.webmanifest")
            .addResourceLocations(locations)
            .setCacheControl(ASK_EACH_TIME)
            .setUseLastModified(false)
            .setEtagGenerator(StaticCacheConfig::contentTag);
        registry.addResourceHandler("/*.png", "/*.svg", "/*.ico")
            .addResourceLocations(locations)
            .setCacheControl(ICON);
    }

    /** The validator a file goes out with: a hash of what is in it, so only the same contents match. */
    static String contentTag(Resource file) {
        // these are the page, the service worker and the manifest, a few kilobytes each
        try (InputStream in = file.getInputStream()) {
            return '"' + HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(in.readAllBytes())) + '"';
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("every Java runtime has SHA-256", e);
        }
    }

    @Override
    public void configureContentNegotiation(ContentNegotiationConfigurer configurer) {
        // Spring's own table of file types does not list this one, and a browser wants the manifest named
        configurer.mediaType("webmanifest", MediaType.parseMediaType("application/manifest+json"));
    }
}
