# syntax=docker/dockerfile:1
# The site's image, for Scaleway Serverless Containers. Written by the harness (the host module's
# runtime()), built by the project's continuous integration (never on a person's machine), for
# linux/amd64: the only platform Scaleway runs.
#
# Next.js builds its standalone output here, and only here: this file sets HYPERVIBE_STANDALONE,
# which the project's next.config reads (output: "standalone" when it is set, written there by the
# harness). A server.js and only the dependencies it uses: a small image that starts fast. Every
# other build (pnpm build on a machine) keeps Next.js's usual output. The build sees the environment's
# values through a BuildKit secret (buildenv), mounted the time of `next build` only: never
# written into a layer of the image. The running container gets them from Scaleway. For a preview,
# that file also sets HYPERVIBE_PREVIEW: the project's next.config then answers X-Robots-Tag: noindex
# (Scaleway does not keep previews out of search engines by itself).

FROM node:22-alpine AS deps
WORKDIR /app
RUN corepack enable
# pnpm-workspace.yaml carries the project's overrides and the dependencies allowed to build: without
# it, a frozen install refuses the lockfile (ERR_PNPM_LOCKFILE_CONFIG_MISMATCH). Each * is optional.
COPY package.json pnpm-lock.yaml* pnpm-workspace.yaml* .npmrc* ./
# corepack runs the pnpm that package.json's packageManager names (the harness records the one the
# project was made with): said in the log, for whoever reads a failed build.
RUN pnpm --version && pnpm install --frozen-lockfile

FROM node:22-alpine AS build
WORKDIR /app
RUN corepack enable
COPY --from=deps /app/node_modules ./node_modules
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1 HYPERVIBE_STANDALONE=1
# The values as the shell reads them (KEY='value' lines), exported for the build only.
RUN --mount=type=secret,id=buildenv,required=false \
    set -a; [ -f /run/secrets/buildenv ] && . /run/secrets/buildenv; set +a; \
    pnpm build
RUN test -f .next/standalone/server.js || { echo "next.config must build the standalone output when HYPERVIBE_STANDALONE is set (output: \"standalone\"): the site's image needs it. The harness writes it (scripts/host/next-config.mjs)." >&2; exit 1; }
RUN mkdir -p public

FROM node:22-alpine AS run
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=8080
RUN addgroup -S site && adduser -S site -G site
COPY --from=build /app/public ./public
COPY --from=build --chown=site:site /app/.next/standalone ./
COPY --from=build --chown=site:site /app/.next/static ./.next/static
USER site
EXPOSE 8080
CMD ["node", "server.js"]
