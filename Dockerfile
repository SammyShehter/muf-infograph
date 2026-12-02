FROM node:24-slim AS toolchain
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
COPY package*.json ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/

FROM toolchain AS build
RUN npm ci
COPY . .
RUN npm run build

FROM toolchain AS deps
RUN npm ci --omit=dev --workspace @muf/server --workspace @muf/shared
# Keep the active native builds and their shared objects from the same glibc image.
RUN set -eu; arch="$(node -p process.arch)"; \
    find node_modules/better-sqlite3/prebuilds -type f ! -name "linux-${arch}.node" -delete; \
    rm -rf node_modules/better-sqlite3/deps node_modules/@img/sharp-wasm32 node_modules/@img/*linuxmusl*; \
    mkdir -p /runtime/app/data /runtime/tmp; chmod 1777 /runtime/tmp; chown node:node /runtime/app/data; \
    cp --parents /usr/local/bin/node /etc/passwd /etc/group /etc/nsswitch.conf /runtime; \
    find node_modules -type f \( -name '*.node' -o -name '*.so*' \) -exec ldd {} \; > /tmp/libs; \
    ldd /usr/local/bin/node >> /tmp/libs; \
    awk '{for(i=1;i<=NF;i++) if ($i ~ /^\/(usr\/)?lib/) print $i}' /tmp/libs | sort -u | xargs -r cp -L --parents -t /runtime

FROM scratch
ENV NODE_ENV=production PORT=8080 DATA_DIR=/app/data PATH=/usr/local/bin
WORKDIR /app
COPY --from=deps /runtime/ /
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/apps/server/package.json ./apps/server/
COPY --from=build /app/apps/server/dist ./apps/server/dist
COPY --from=build /app/apps/web/dist ./apps/web/dist
COPY --from=build /app/packages/shared/package.json ./packages/shared/
COPY --from=build /app/packages/shared/dist ./packages/shared/dist
USER node
RUN ["node","-e","new (require('better-sqlite3'))(':memory:').close();require('sharp')({create:{width:1,height:1,channels:3,background:'black'}}).webp().toBuffer()"]
EXPOSE 8080
HEALTHCHECK CMD ["node","-e","fetch('http://127.0.0.1:'+process.env.PORT+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node","apps/server/dist/index.js"]
