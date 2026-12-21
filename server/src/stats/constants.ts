/**
 * Every threshold the stats engine tests against. They live here so a
 * definition change is one edit and so `statsVersion` has something to point
 * at: bump it whenever a value below moves, or stored rollups mean two
 * different things at once.
 */

/**
 * What the stored rollups in `session_stats` were computed by. Bump it
 * whenever a threshold below moves or `computeStats` changes what a column
 * means: the indexer then recomputes every session, including files whose
 * mtime and size have not changed since they were last indexed.
 */
export const STATS_VERSION = 3;

/**
 * How many turns a live session runs before the watcher tail recomputes its
 * rollup (spec § Evaluation cadence). Each tick is a full reparse of the
 * transcript, so this is a cost ceiling as much as a freshness floor.
 */
export const STATS_LIVE_RECOMPUTE_TURNS = 10;

/**
 * Duration histogram boundaries in milliseconds, log₂ apart. Stored per tool
 * so the overview can merge sessions and read a p50 off the merged counts
 * without keeping every individual duration.
 */
export const HIST_BUCKET_BOUNDS_MS = [250, 500, 1000, 2000, 4000, 8000, 16000, 32000, 64000];

/** One bucket below the first bound, one between each pair, one above the last. */
export const HIST_BUCKET_COUNT = HIST_BUCKET_BOUNDS_MS.length + 1;

/** The prefix the CLI gives every MCP tool: `mcp__<server>__<tool>`. */
export const MCP_TOOL_PREFIX = 'mcp__';

/**
 * Tools whose `tool_use` → `tool_result` gap is the user answering, not work:
 * a question and a plan approval. Their runs are human wait, never tool time
 * (spec 2026-09-30-human-wait-tools-design).
 */
export const HUMAN_WAIT_TOOLS = new Set(['AskUserQuestion', 'ExitPlanMode']);

/** Both the tool leaderboard's slowest and most-expensive rankings stop here. */
export const TOOL_LEADERBOARD_LIMIT = 10;

/**
 * A message's excerpt in the session stats list: the first non-empty line of
 * the prompt, cut to this many characters, ellipsis included. Read time
 * only — nothing stored depends on it, so moving it needs no STATS_VERSION.
 */
export const MESSAGE_EXCERPT_MAX_CHARS = 140;

/**
 * A tool call's short label in the session stats list (a Bash description,
 * a file's base name, a subagent's description), cut to this many
 * characters, ellipsis included. Read time only, like MESSAGE_EXCERPT_MAX_CHARS.
 */
export const TOOL_LABEL_MAX_CHARS = 60;
