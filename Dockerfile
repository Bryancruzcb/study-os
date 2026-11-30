# One image serves the whole app: the React build goes into Spring Boot's static folder, so the
# page and /api share an origin and no proxy or CORS setup sits between them.

FROM node:26-slim AS web
WORKDIR /web
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

FROM maven:3.9-eclipse-temurin-21 AS api
WORKDIR /api
COPY backend/pom.xml ./
RUN mvn -B -q dependency:go-offline
COPY backend/src ./src
COPY --from=web /web/dist ./src/main/resources/static
# the suites run in CI; the image only packages what already passed there
RUN mvn -B -q package -Dmaven.test.skip=true
# one jar holding 114 others is slow to open, so it is unpacked into a small app.jar and a lib
# folder. The class archive below also needs it this way: it cannot read a jar inside a jar
RUN cp target/studyos-backend-0.1.0.jar app.jar \
    && java -Djarmode=tools -jar app.jar extract --destination unpacked

FROM eclipse-temurin:21-jre
# PowerPoint uploads are drawn to pages on the server. These are the open fonts with the
# same metrics as Calibri, Cambria, Arial, Times and Courier, so a deck's text keeps its
# line breaks instead of running off the slide in a fallback font
RUN apt-get update \
    && apt-get install -y --no-install-recommends fonts-crosextra-carlito fonts-crosextra-caladea fonts-liberation \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
# the libraries first: they change far less often than the app, so a deploy reuses this layer
COPY --from=api /api/unpacked/lib ./lib
COPY --from=api /api/unpacked/app.jar ./
# free hosts give 512 MB: leave room outside the heap, and trade peak speed for a faster start
ENV JAVA_TOOL_OPTIONS="-XX:MaxRAMPercentage=60 -XX:+UseSerialGC -XX:TieredStopAtLevel=1"
# Most of a start on the free host's small CPU is the JVM loading and checking some 18,000
# classes. This starts the app once, as far as a built context, and saves the classes it loaded
# in app.jsa, which takes about a third off a start (docs/DEPLOY.md has the measurements).
# - It runs here, after the files are in place and under the flags above, because the JVM only
#   takes an archive made by the same JVM, with the same flags, from the same files.
# - MaxRAM stands in for the host's 512 MB. A build machine with far more would lay the heap
#   out another way, and the archive would then be refused there without a word.
# - No database can be reached during a build, so everything that would ask one at start is
#   off for this one run. Spring Session still looks for one, finds none and carries on; the
#   last flag keeps that one stack trace out of the build log. No API key is needed either.
RUN java -XX:MaxRAM=512m -XX:ArchiveClassesAtExit=app.jsa -Xlog:cds=error \
      -Dspring.context.exit=onRefresh \
      -Dspring.flyway.enabled=false \
      -Dspring.jpa.properties.hibernate.boot.allow_jdbc_metadata_access=false \
      -Dspring.jpa.database-platform=org.hibernate.dialect.PostgreSQLDialect \
      -Dspring.session.jdbc.initialize-schema=never \
      -Dspring.sql.init.mode=never \
      -Dlogging.level.org.springframework.jdbc.support.SQLErrorCodesFactory=ERROR \
      -jar app.jar \
    && java -XX:MaxRAM=512m -Xshare:on -XX:SharedArchiveFile=app.jsa -cp app.jar -version
EXPOSE 8080
# At a real start an archive the JVM cannot use is skipped without a word, and the app starts
# the slow way. So the line after the training run asks for it with -Xshare:on, which refuses
# to start without it: an archive that would not be used fails the build here.
CMD ["java", "-XX:SharedArchiveFile=app.jsa", "-jar", "app.jar"]
