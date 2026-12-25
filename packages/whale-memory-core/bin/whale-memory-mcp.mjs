#!/usr/bin/env node
// 旧包名留的一层壳，由 tools/old-packages.mjs 生成。东西都在 then-later 里。
import { isMainModule, load } from '../then-later.mjs'

export const { CANDIDATES_ONLY_NOTE, EMPTY_RECALL_NOTE, IMAGINED_OFF_DESCRIPTION, IMAGINED_OFF_RESULT, IMAGINED_TEST_NOTE, IMAGINED_TOOL_DESCRIPTION, KNOWN_FLAGS, LOOP_HINT_AFTER, SEARCH_MAX_CHARS, SEARCH_TOOL_DESCRIPTION, TRY_SEARCH_NOTE, USAGE, buildTools, createLoopGuard, createServer, imaginedOffTool, main, meaningNote, parseArgs, parseDataOptions, searchAllows, serve, startHttp, toolFailure, withTestNote } = await load('bin/mcp.mjs')

if (isMainModule(import.meta.url)) await main(process.argv.slice(2))
