# whale-memory MCP server (stdio), run straight from the repository source.
# The core has no third-party dependencies, so the build installs nothing from the network.
#
#   docker build -t whale-memory .
#   docker run -i --rm -v whale-memory-data:/data whale-memory
#
# Memory lives in /data (mount a volume to keep it). Extra arguments are passed to the server,
# for example `--readonly true`.

FROM node:22-alpine

WORKDIR /app
COPY packages/core ./packages/core

RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]

ENTRYPOINT ["node", "/app/packages/core/bin/whale-memory-mcp.mjs", "--data", "/data"]
