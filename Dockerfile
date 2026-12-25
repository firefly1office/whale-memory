# then-later MCP server (stdio), run straight from the repository source.
# The core has no third-party dependencies, so the build installs nothing from the network.
#
#   docker build -t then-later .
#   docker run -i --rm -v then-later-data:/data then-later
#
# Memory lives in /data (mount a volume to keep it). If you ran this before the project was renamed, keep the
# volume name you already have: your memories are in that volume, and a new name would start an empty one.
# Extra arguments are passed to the server, for example `--readonly true`.

FROM node:22-alpine

WORKDIR /app
COPY packages/core ./packages/core

RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]

ENTRYPOINT ["node", "/app/packages/core/bin/mcp.mjs", "--data", "/data"]
