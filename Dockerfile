# syntax=docker/dockerfile:1.7@sha256:a57df69d0ea827fb7266491f2813635de6f17269be881f696fbfdf2d83dda33e

FROM node:22.23.2-bookworm-slim@sha256:83f487e0a63425e5b4d146fb5e5be574bcbe1b7b843d3ebafdd95eaf7767a7e5 AS web-build

WORKDIR /build

COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm \
    npm ci --no-audit --no-fund

COPY index.html postcss.config.mjs tsconfig.json tsconfig.node.json vite.config.ts ./
COPY public ./public
COPY src ./src
COPY tests ./tests
COPY backend/realtime/realtime-policy.json ./backend/realtime/realtime-policy.json

RUN npm run build


FROM maven:3.9.11-eclipse-temurin-21@sha256:6fdc855a6ed81d288ca7ca37ac6ff5e9308b612485c0801d70b25a858c83d237 AS openpdf-build

WORKDIR /build

COPY workers/openpdf/pom.xml ./pom.xml
RUN --mount=type=cache,target=/root/.m2 \
    mvn -q dependency:go-offline

COPY workers/openpdf/src ./src
RUN --mount=type=cache,target=/root/.m2 \
    mvn -q package -DskipTests


FROM cgr.dev/chainguard/wolfi-base:latest@sha256:349d1adbd25aa286f696c7b98fecf82e61949dffb6bc10f408958125ef678464 AS wolfi

# Wolfi 2.11.0-r0 predates the upstream fixes in Expat PRs 1537, 1542, 1535 and 1545.
# Remove this temporary build when the distribution ships those fixes.
FROM wolfi AS expat-build
WORKDIR /build
RUN apk add --no-cache bash build-base cmake samurai
ADD --checksum=sha256:b842107833af970c7bf2a8b77648a69edc00610af83b9d27c25028009a178b4c \
    https://codeload.github.com/libexpat/libexpat/tar.gz/c878885fe8fbee8b63ab2d7068be70c83cd7f1b4 expat.tar.gz
RUN tar -xzf expat.tar.gz --strip-components=1 \
    && cmake -S expat -B out -G Ninja -DCMAKE_BUILD_TYPE=Release \
        -DCMAKE_C_FLAGS="-D_FORTIFY_SOURCE=3 -fstack-protector-strong" \
        -DCMAKE_SHARED_LINKER_FLAGS="-Wl,-z,relro,-z,now" \
        -DEXPAT_BUILD_TESTS=ON -DEXPAT_BUILD_DOCS=OFF -DEXPAT_BUILD_EXAMPLES=OFF \
    && cmake --build out --parallel 2
RUN ctest --test-dir out --no-tests=error --output-on-failure \
    && strip --strip-unneeded -o /build/libexpat.so.1 out/libexpat.so.1


FROM wolfi AS python-base

RUN --mount=type=bind,from=expat-build,source=/build,target=/patched \
    apk upgrade --no-cache \
    && apk add --no-cache python-3.11-base fontconfig ttf-dejavu qpdf \
        'libexpat1>=2.11.0-r0' 'sqlite-libs>=3.55.0-r0' 'ncurses>=6.6.20261212-r0' \
    && if apk info -e 'libexpat1=2.11.0-r0'; then \
        install -m 755 /patched/libexpat.so.1 "$(readlink -f /usr/lib/libexpat.so.1)" \
        && install -Dm 644 /patched/expat/COPYING /usr/share/licenses/expat/COPYING \
        && echo c878885fe8fbee8b63ab2d7068be70c83cd7f1b4 > /usr/share/licenses/expat/upstream-commit; \
    fi


FROM python-base AS python-build

COPY requirements-server.txt /build/requirements-server.txt
RUN --mount=type=cache,target=/root/.cache/pip \
    apk add --no-cache py3.11-pip-base \
    && python3.11 -m venv --without-pip /opt/venv \
    && python3.11 -m pip --python /opt/venv install --require-hashes --only-binary=:all: \
        --requirement /build/requirements-server.txt


FROM python-base AS runtime

RUN apk add --no-cache openjdk-21-jre-headless \
    && addgroup -S -g 10001 claros \
    && adduser -S -D -H -u 10001 -G claros -h /nonexistent -s /sbin/nologin claros

ARG VCS_REF="unknown"
ARG BUILD_DATE="unknown"
ARG SOURCE_URL="https://github.com/unknown/unknown"

LABEL org.opencontainers.image.title="Claros V2" \
    org.opencontainers.image.description="Claros V2 FastAPI and Vite service" \
    org.opencontainers.image.source="${SOURCE_URL}" \
    org.opencontainers.image.revision="${VCS_REF}" \
    org.opencontainers.image.created="${BUILD_DATE}"

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PYTHONPATH=/app \
    LANG=C.UTF-8 \
    PORT=8080 \
    CLAROS_ENVIRONMENT=production \
    CLAROS_STORAGE_BACKEND=gcs \
    JAVA_HOME=/usr/lib/jvm/java-21-openjdk \
    PATH="/opt/venv/bin:/usr/lib/jvm/java-21-openjdk/bin:${PATH}"

WORKDIR /app

COPY --from=python-build /opt/venv /opt/venv
COPY --chown=0:0 backend ./backend
RUN python -m compileall -q backend
RUN python -c "from backend.realtime.rtc import Microphone; from backend.realtime.turns import Detector, probability; d=Detector(); d.speech(bytes(1920)); probability(bytes(d.audio))"
COPY --chown=0:0 assets ./assets
COPY --chown=0:0 public ./public
COPY --chown=0:0 scripts/gate3-container-entrypoint.py ./scripts/gate3-container-entrypoint.py
COPY --from=openpdf-build --chown=0:0 \
    /build/target/claros-openpdf-worker-0.1.0-SNAPSHOT-all.jar \
    ./workers/openpdf/target/claros-openpdf-worker-0.1.0-SNAPSHOT-all.jar
COPY --from=web-build --chown=0:0 /build/dist ./dist

USER 10001:10001

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD ["python", "-c", "import json, os, urllib.request; response = urllib.request.urlopen('http://127.0.0.1:' + os.environ.get('PORT', '8080') + '/health', timeout=4); assert response.status == 200 and json.load(response) == {'status': 'ok'}"]

ENTRYPOINT ["python", "scripts/gate3-container-entrypoint.py"]
