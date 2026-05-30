import { spawn } from 'child_process';
import * as vscode from 'vscode';

export interface CliRunOptions {
  cwd: string;
  model?: string;
  timeoutMs?: number;
  onStderr?: (chunk: string) => void;
  onStdout?: (chunk: string) => void;
  signal?: vscode.CancellationToken;
  /**
   * When set, Claude is allowed to use these tools during the run.
   * Use this for the structural exploration pass so Claude can Read/Grep the repo.
   * Example: ['Read', 'Grep', 'Glob']
   */
  allowedTools?: string[];
  /**
   * Session id for prompt-cache reuse across calls. First call with a fresh
   * id creates the session (--session-id). Subsequent calls with the same id
   * + resume=true continue it (--resume <id>), which reuses cache_read for
   * everything the prior call already cached — typically 60-90% cost saving.
   *
   * Reuse requires the SAME set of tools across calls; changing tools (e.g.
   * Read,Grep,Glob → '') invalidates most of the cache.
   */
  sessionId?: string;
  /**
   * When true and sessionId is set, the CLI is invoked with --resume <id>
   * instead of --session-id <id>. Caller is responsible for setting this to
   * true only on calls AFTER a successful first call that created the session.
   */
  resume?: boolean;
  /**
   * optional JSON Schema for structured outputs. When set, the CLI is
   * invoked with `--json-schema <serialized>` and the resulting
   * `structured_output` field on the result event is captured into
   * CliResult.structuredOutput. The text response is also still populated so
   * callers can fall back to the parser when structured_output is absent
   * (older CLI versions, validation retry exhausted, etc.).
   *
   * Compatible with --output-format stream-json — stream events still fire
   * for live progress; the validated object is delivered alongside.
   */
  jsonSchema?: object;
  /**
   * text appended to the CLI's default system prompt via
   * --append-system-prompt. Designed to carry the wording-stable portion
   * of the review preamble (role + style rules) so the CLI hashes it
   * once and reuses cache across every call within the review. Variable
   * context (project ctx, depth, lang) belongs in the user prompt.
   *
   * When the installed CLI doesn't support --append-system-prompt, the
   * content is folded into the user prompt (with a delimiter) so the
   * model still receives it — at the cost of cache reuse.
   */
  appendSystemPrompt?: string;
  /**
   * when true, pass --exclude-dynamic-system-prompt-sections so the
   * CLI moves working-directory / environment / memory-paths sections out
   * of the system prompt and into the first user message. Improves cache
   * reuse across different working directories. Silently ignored when the
   * CLI doesn't advertise the flag.
   */
  excludeDynamicSystemPromptSections?: boolean;
  /**
   * Opus-4.8 reasoning effort for the session (--effort). Set it only on the
   * call that CREATES the session (not on --resume): --effort is documented as
   * a session-level setting, so the orchestrator sends it once at session init
   * and lets resumed calls inherit it — sidestepping the unverified
   * change-effort-on-resume interaction. Silently ignored when the installed
   * CLI doesn't advertise --effort. Affects thinking/output tokens (latency +
   * quality), not the cache_creation cost bucket.
   */
  effort?: CliEffort;
}

/** Opus-4.8 --effort levels, lowest → highest reasoning. */
export type CliEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

/**
 * Feature-detection policy for optional CLI flags
 * -----------------------------------------------
 * Baseline flags (always pushed; if missing, the extension can't function):
 *   --print, --verbose, --input-format, --output-format,
 *   --tools / --allowedTools, --model
 *
 * Gated optional flags (skipped silently when --help doesn't advertise them;
 * a diagnostic line is emitted via onStderr so the user sees what was lost):
 *   --include-partial-messages   live streaming (final result still arrives)
 *   --session-id / --resume      cross-call cache reuse via session
 *   --json-schema                structured output; falls back to text parser
 *   --append-system-prompt       role/style prompt; folded into user prompt
 *   --exclude-dynamic-system-prompt-sections  cache-key normalization
 */

/**
 * Token usage reported by the Claude CLI for a single run.
 *
 * Key insight from inspecting raw NDJSON: `inputTokens` is NOT the total input
 * — it's only the fresh, non-cacheable portion. The full input the model saw
 * is `inputTokens + cacheCreationTokens + cacheReadTokens`. A pass that reuses
 * a cached context shows `inputTokens=6, cacheReadTokens=50000` rather than
 * `inputTokens=50000`. Treat them as additive when reporting "input the model
 * actually processed", and prefer cacheReadTokens for cost (it's ~10× cheaper).
 *
 * All fields are optional because older CLI versions may not emit them and
 * caching fields only appear when caching actually fires. Null vs 0 is
 * preserved so the telemetry log can distinguish "CLI did not report" from
 * "reported zero".
 */
export interface CliUsage {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheCreationTokens?: number;
}

/**
 * Per-model usage breakdown from the result event. The CLI internally uses
 * Haiku for some operations (e.g. routing, summarization) and Opus for the
 * main response — so a single "run" can consume tokens against multiple
 * models, each with its own cost. Keyed by model id as the CLI reports it.
 */
export interface CliModelUsage {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheCreationTokens?: number;
  costUsd?: number;
}

export interface CliToolInvocation {
  name: string;
}

export interface CliResult {
  text: string;
  exitCode: number;
  durationMs: number;
  usage: CliUsage;
  /**
   * Total cost in USD as reported by the CLI's result event. The CLI does the
   * math against current model prices, so we don't have to maintain a price
   * table. Undefined when the CLI didn't include it (older versions / errors).
   */
  costUsd?: number;
  /**
   * Per-model usage + cost breakdown from result.modelUsage. Useful to see
   * Haiku-vs-Opus split — the visible response uses Opus but the CLI may
   * spend Haiku tokens under the hood for routing.
   */
  modelUsage: Record<string, CliModelUsage>;
  toolsInvoked: CliToolInvocation[];
  apiRetries: number;
  /**
   * validated JSON object emitted in the result event when
   * --json-schema was passed AND validation succeeded. Callers should
   * prefer this over JSON.parse(text) — it's already validated against
   * the schema and skips extractJson's fragile fenced-block recovery.
   * Undefined when no schema was requested, the CLI is too old to
   * support it, or validation hit its retry limit.
   */
  structuredOutput?: unknown;
}

/**
 * Thrown when the Claude CLI exits because Anthropic's Usage Policy refused the
 * request as security-sensitive ("cyber") content — a stop_reason=refusal. This
 * is a CONTENT decision, not a setup / auth / network failure, so callers treat
 * it specially: the orchestrator auto-skips the offending pass (retrying the
 * identical prompt is deterministically futile) and lets the rest of the review
 * complete instead of surfacing the misleading "is the CLI installed?" error.
 */
export class CliContentRefusalError extends Error {
  readonly isContentRefusal = true;
  constructor(message: string) {
    super(message);
    this.name = 'CliContentRefusalError';
  }
}

/**
 * True when err is a content-policy refusal. Checks instanceof AND a duck-typed
 * flag so detection survives the error crossing module boundaries / re-wraps.
 */
export function isCliContentRefusal(err: unknown): boolean {
  return err instanceof CliContentRefusalError
    || (typeof err === 'object' && err !== null && (err as { isContentRefusal?: boolean }).isContentRefusal === true);
}

/**
 * Feature detection: parse `claude --help` once per CLI path to learn which
 * long-form flags the installed CLI supports. Older CLI versions reject
 * unknown flags with a non-zero exit and "error: unknown option ...", which
 * would otherwise break reviews when callers opt into newer optimizations
 * (e.g. --exclude-dynamic-system-prompt-sections).
 *
 * Cached at module scope so a single process pays the spawn cost at most
 * once per cliPath, even though extension.ts builds a fresh client per
 * command. Falls back to an empty set on timeout/spawn errors — callers
 * then degrade gracefully by skipping the optional flag.
 */
const cliFeatureCache = new Map<string, Promise<Set<string>>>();

function detectCliFeatures(cliPath: string): Promise<Set<string>> {
  const cached = cliFeatureCache.get(cliPath);
  if (cached) return cached;
  const p = new Promise<Set<string>>((resolve) => {
    let settled = false;
    const done = (flags: Set<string>) => {
      if (settled) return;
      settled = true;
      resolve(flags);
    };
    try {
      const proc = spawn(cliPath, ['--help'], { env: { ...process.env } });
      let out = '';
      proc.stdout.on('data', (d) => { out += d.toString(); });
      proc.on('error', () => done(new Set()));
      proc.on('close', () => {
        const flags = new Set<string>();
        for (const m of out.matchAll(/--[a-z][a-z0-9-]+/gi)) flags.add(m[0]);
        done(flags);
      });
      setTimeout(() => {
        try { proc.kill(); } catch { /* ignore */ }
        done(new Set());
      }, 5000);
    } catch {
      done(new Set());
    }
  });
  cliFeatureCache.set(cliPath, p);
  // Non-sticky on failure: if detection resolved to an EMPTY set (spawn error
  // or --help timeout), drop the cache entry so a later call retries instead
  // of disabling every optional optimization flag (--session-id, --json-schema,
  // --append-system-prompt, --exclude-dynamic-system-prompt-sections) for the
  // entire review. A single transient `claude --help` hiccup used to poison the
  // whole run; now only the one pass that raced the hiccup loses the flags.
  void p.then((flags) => {
    if (flags.size === 0) cliFeatureCache.delete(cliPath);
  });
  return p;
}

/**
 * Invokes the Claude Code CLI in non-interactive ("print") mode.
 *
 * The CLI is expected to accept the prompt on stdin and respond on stdout
 * with `--print` (alias `-p`). We pass `--output-format text` for a clean
 * single string back. This contract matches Claude Code 1.x behaviour.
 *
 * No API key is needed — the CLI uses the user's local Claude Code login.
 */
export class ClaudeCliClient {
  constructor(private cliPath: string) {}

  /**
   * Warm the `--help` feature-detection cache off the critical path. Fire-and-
   * forget: the first real run() awaits the SAME cached Promise, so prewarming
   * while the orchestrator does its git + project-context IO removes the
   * detection spawn from the first pass's latency (~0.3-1.5s, up to the 5s
   * timeout in the worst case). Safe to call repeatedly — the cache de-dupes
   * by cliPath, and the non-sticky failure path means a prewarm that hit a
   * transient error won't poison later runs.
   */
  prewarm(): void {
    void detectCliFeatures(this.cliPath);
  }

  async ping(): Promise<{ ok: boolean; error?: string }> {
    try {
      const r = await this.run('Reply with the single word PONG.', { cwd: process.cwd(), timeoutMs: 30000 });
      return { ok: /PONG/i.test(r.text) };
    } catch (e: any) {
      return { ok: false, error: e?.message ?? String(e) };
    }
  }

  async run(prompt: string, opts: CliRunOptions): Promise<CliResult> {
    // Feature-gate every optional flag against the installed CLI. Older CLI
    // versions reject unknown flags with a non-zero exit ("error: unknown
    // option ..."), so we parse --help once per cliPath and only push flags
    // the binary actually advertises. Detection that fails (empty set) is
    // treated as "skip optional flags" — conservative, so reviews still run.
    const supported = await detectCliFeatures(this.cliPath);
    const detectionFailed = supported.size === 0;
    const ok = (flag: string) => supported.has(flag);
    const skippedFlags: string[] = [];
    const noteSkip = (flag: string) => { skippedFlags.push(flag); };

    const useIncludePartial = ok('--include-partial-messages');
    if (!useIncludePartial && !detectionFailed) noteSkip('--include-partial-messages');

    const wantSession = !!opts.sessionId;
    const sessionFlag = opts.resume ? '--resume' : '--session-id';
    const useSession = wantSession && ok(sessionFlag);
    if (wantSession && !useSession && !detectionFailed) noteSkip(sessionFlag);

    const wantJsonSchema = !!opts.jsonSchema;
    const useJsonSchema = wantJsonSchema && ok('--json-schema');
    if (wantJsonSchema && !useJsonSchema && !detectionFailed) noteSkip('--json-schema');

    const wantAppendSP = !!opts.appendSystemPrompt;
    const useAppendSP = wantAppendSP && ok('--append-system-prompt');
    if (wantAppendSP && !useAppendSP && !detectionFailed) noteSkip('--append-system-prompt');

    const wantExcludeDynamic = opts.excludeDynamicSystemPromptSections === true;
    const useExcludeDynamic = wantExcludeDynamic && ok('--exclude-dynamic-system-prompt-sections');
    if (wantExcludeDynamic && !useExcludeDynamic && !detectionFailed) noteSkip('--exclude-dynamic-system-prompt-sections');

    const wantEffort = !!opts.effort;
    const useEffort = wantEffort && ok('--effort');
    if (wantEffort && !useEffort && !detectionFailed) noteSkip('--effort');

    // When --append-system-prompt isn't supported, fold the role/style suffix
    // into the user prompt with a delimiter so the model still receives it.
    // We lose the prompt-cache benefit (it's now part of variable content)
    // but the review keeps its guidance — semantically correct over fast.
    const effectivePrompt = wantAppendSP && !useAppendSP
      ? `${opts.appendSystemPrompt}\n\n---\n\n${prompt}`
      : prompt;

    const start = Date.now();
    return new Promise((resolve, reject) => {
      // stream-json gives us per-event updates so the UI can show real progress
      // instead of waiting for the final answer.
      const args = [
        '--print',
        '--verbose',
        '--input-format', 'stream-json',
        '--output-format', 'stream-json',
      ];
      if (useIncludePartial) args.push('--include-partial-messages');
      if (opts.model) args.push('--model', opts.model);
      if (opts.allowedTools && opts.allowedTools.length > 0) {
        args.push('--allowedTools', opts.allowedTools.join(' '));
      } else {
        // Default: no tools — reviews work on the prompt only.
        args.push('--tools', '');
      }
      // Session reuse: --session-id <uuid> creates the session; --resume <uuid>
      // continues an existing one. Mutually exclusive. The CLI rejects
      // --session-id if the id already exists, so the orchestrator must track
      // session lifecycle (first call uses session-id, the rest use resume).
      if (useSession) {
        args.push(sessionFlag, opts.sessionId!);
      }
      // structured output validated against a JSON Schema. The CLI's
      // own validator retries the model when output doesn't match the
      // schema, so by the time we get the result event the object is
      // already conformant (or the CLI emits an error subtype that we
      // capture via diagnostics). Compatible with stream-json mode.
      if (useJsonSchema) {
        args.push('--json-schema', JSON.stringify(opts.jsonSchema));
      }
      // cache-friendly system-prompt management. The stable role +
      // style-of-feedback rules are appended to the CLI's default system
      // prompt so they hash once and cache across every pass. The
      // exclude-dynamic flag moves working-dir/env/memory-paths out of
      // the system prompt so two users on different machines reviewing
      // the same change get the same cache key.
      if (useAppendSP) {
        args.push('--append-system-prompt', opts.appendSystemPrompt!);
      }
      if (useExcludeDynamic) {
        args.push('--exclude-dynamic-system-prompt-sections');
      }
      // Opus-4.8 reasoning dial. Only set on session-init calls (the caller
      // omits opts.effort on --resume) so we never change effort mid-session.
      if (useEffort) {
        args.push('--effort', opts.effort!);
      }

      const proc = spawn(this.cliPath, args, {
        cwd: opts.cwd,
        env: { ...process.env, CLAUDE_NONINTERACTIVE: '1' },
      });

      // Claude CLI in stream-json mode emits the assistant text in THREE
      // overlapping forms — we must pick exactly one, otherwise the final
      // JSON gets duplicated and downstream parsing fails:
      //
      //   1) stream_event text_delta events  (incremental chars while streaming)
      //   2) one `assistant` event with the FULL content                (mid-stream)
      //   3) one `result/success` event with the FULL result            (at end)
      //
      // Source-of-truth selection rules below:
      //   - Prefer the `result` event (canonical, complete, deterministic).
      //   - Fallback to `assistant` event if no result was emitted.
      //   - Fallback to concatenated text_deltas otherwise.
      const streamedText: string[] = [];     // accumulated text_delta chunks
      let assistantText = '';                // text from the `assistant` event
      let resultText = '';                   // text from the final `result` event
      let rawOutput = '';                    // raw NDJSON for debug
      let lineBuf = '';
      let stderr = '';
      let killed = false;
      // Diagnostics surfaced when the CLI exits non-zero. The CLI emits the real
      // failure reason (e.g. SSL/proxy errors, auth refresh failures) as JSON events
      // on stdout — not on stderr — so without this the user sees an empty stderr.
      const diagnostics: string[] = [];

      // Surface any flags we had to skip because the installed CLI doesn't
      // support them. Both visible to the user (onStderr → OutputChannel +
      // log event) and folded into the failure message if the run fails.
      if (detectionFailed) {
        const msg = `[cliClient] could not detect CLI features (--help failed or timed out); optional optimizations skipped`;
        diagnostics.push(msg);
        opts.onStderr?.(msg + '\n');
      }
      for (const f of skippedFlags) {
        const detail = f === '--append-system-prompt'
          ? ' (content folded into user prompt as fallback)'
          : '';
        const msg = `[cliClient] CLI does not support ${f}; skipping${detail}`;
        diagnostics.push(msg);
        opts.onStderr?.(msg + '\n');
      }
      // Telemetry sinks: usage from message_delta and result events, tools the
      // model invoked, and CLI-level api_retry events. message_delta.usage is
      // accumulative within a single message so the last one wins; result.usage
      // is the canonical end-of-run total when present. costUsd + modelUsage
      // come from the result event only.
      let streamUsage: CliUsage = {};
      let resultUsage: CliUsage | undefined;
      let costUsd: number | undefined;
      let modelUsage: Record<string, CliModelUsage> = {};
      const toolsInvoked: CliToolInvocation[] = [];
      let apiRetries = 0;
      // validated object from result.structured_output. Only set when
      // opts.jsonSchema was passed AND the CLI succeeded validation.
      let structuredOutput: unknown | undefined;

      const timeout = setTimeout(() => {
        killed = true;
        proc.kill('SIGTERM');
        reject(new Error(`Claude CLI timed out after ${opts.timeoutMs}ms`));
      }, opts.timeoutMs ?? 600000);

      if (opts.signal) {
        opts.signal.onCancellationRequested(() => {
          killed = true;
          proc.kill('SIGTERM');
          // If the CLI is stuck mid-handshake (e.g. SSL retry loop), SIGTERM
          // can be absorbed. Escalate to SIGKILL so the user can actually
          // cancel and restart.
          setTimeout(() => {
            try {
              if (proc.exitCode === null && proc.signalCode === null) {
                proc.kill('SIGKILL');
              }
            } catch { /* already gone */ }
          }, 2000).unref?.();
          clearTimeout(timeout);
          reject(new Error('Cancelled'));
        });
      }

      proc.stdout.on('data', (d: Buffer) => {
        const s = d.toString('utf8');
        rawOutput += s;
        lineBuf += s;
        // process complete NDJSON lines
        const lines = lineBuf.split('\n');
        lineBuf = lines.pop() ?? '';
        for (const raw of lines) {
          const line = raw.trim();
          if (!line) continue;
          let evt: any;
          try {
            evt = JSON.parse(line);
          } catch {
            // Not JSON — usually a plain-text error (e.g. "API Error: SSL
            // certificate verification failed"). Keep it for the failure message.
            diagnostics.push(line);
            opts.onStdout?.(line);
            continue;
          }
          handleStreamEvent(evt, opts, {
            appendStream: (t) => streamedText.push(t),
            // If the model emits multiple `assistant` events (e.g. tool-use
            // sequences), keep the longest one — it's the most complete.
            setAssistant: (t) => { if (t.length > assistantText.length) assistantText = t; },
            setResult: (t) => { resultText = t; },
            addDiagnostic: (t) => diagnostics.push(t),
            recordStreamUsage: (u) => { streamUsage = mergeUsage(streamUsage, u); },
            recordResultUsage: (u) => { resultUsage = mergeUsage(resultUsage ?? {}, u); },
            recordCost: (c) => { costUsd = c; },
            recordModelUsage: (m) => { modelUsage = m; },
            recordTool: (t) => { toolsInvoked.push(t); },
            recordRetry: () => { apiRetries += 1; },
            // capture validated object when the CLI emits one.
            setStructuredOutput: (o) => { structuredOutput = o; },
          });
        }
      });
      proc.stderr.on('data', (d: Buffer) => {
        const s = d.toString('utf8');
        stderr += s;
        opts.onStderr?.(s);
      });
      proc.on('error', (e) => {
        clearTimeout(timeout);
        reject(new Error(`Failed to spawn Claude CLI '${this.cliPath}': ${e.message}`));
      });
      proc.on('close', (code) => {
        clearTimeout(timeout);
        if (killed) return;
        if (code !== 0) {
          // Distinguish an Anthropic content-policy refusal (stop_reason=refusal)
          // from a real CLI failure. The refusal is a CONTENT decision — common
          // when reviewing security-sensitive code — so we surface a precise,
          // non-alarming message and a typed error the orchestrator auto-skips,
          // instead of the misleading "is the CLI installed?" text.
          if (isContentRefusalText(rawOutput) || isContentRefusalText(stderr) || diagnostics.some(isContentRefusalText)) {
            reject(new CliContentRefusalError(buildContentRefusalMessage()));
          } else {
            reject(new Error(buildFailureMessage(this.cliPath, code, stderr, diagnostics, rawOutput)));
          }
          return;
        }

        // Pick the single source of truth for the assistant's text.
        // result > assistant > streamedText.
        let stdout: string;
        let source: 'result' | 'assistant' | 'stream' | 'empty';
        if (resultText && resultText.trim()) {
          stdout = resultText;
          source = 'result';
        } else if (assistantText && assistantText.trim()) {
          stdout = assistantText;
          source = 'assistant';
        } else if (streamedText.length > 0) {
          stdout = streamedText.join('');
          source = 'stream';
        } else {
          stdout = '';
          source = 'empty';
        }

        // Sanity log so future regressions are obvious in the OutputChannel.
        opts.onStderr?.(`[cliClient] response source=${source} length=${stdout.length}`);

        // Prefer result.usage (canonical end-of-run total) over the running
        // stream tally — the latter only sees message_delta increments and
        // misses fields the result event collapses.
        const finalUsage: CliUsage = resultUsage ?? streamUsage;

        resolve({
          text: stdout,
          exitCode: code ?? 0,
          durationMs: Date.now() - start,
          usage: finalUsage,
          costUsd,
          modelUsage,
          toolsInvoked,
          apiRetries,
          structuredOutput,
        });
      });

      // stream-json input expects newline-delimited user messages.
      const userMsg = {
        type: 'user',
        message: { role: 'user', content: effectivePrompt },
      };
      proc.stdin.write(JSON.stringify(userMsg) + '\n');
      proc.stdin.end();
    });
  }
}

interface TextSinks {
  appendStream:  (text: string) => void;  // text_delta chunks (mid-stream)
  setAssistant:  (text: string) => void;  // text from `assistant` event
  setResult:     (text: string) => void;  // text from `result/success` event
  addDiagnostic: (text: string) => void;  // api_retry / result error / other failure signals
  recordStreamUsage: (u: CliUsage) => void;  // message_delta.usage (last one wins per message)
  recordResultUsage: (u: CliUsage) => void;  // result.usage (canonical end-of-run total)
  recordCost:    (usd: number) => void;  // result.total_cost_usd
  recordModelUsage: (m: Record<string, CliModelUsage>) => void;  // result.modelUsage
  recordTool:    (t: CliToolInvocation) => void;  // content_block_start tool_use
  recordRetry:   () => void;  // system api_retry event
  /** result.structured_output — validated object when --json-schema is set. */
  setStructuredOutput: (o: unknown) => void;
}

/**
 * Merge two CliUsage objects field-by-field, preferring the incoming non-null
 * value. Used to fold accumulative message_delta.usage into a running total
 * without losing fields the latest event didn't repeat.
 */
function mergeUsage(base: CliUsage, incoming: CliUsage): CliUsage {
  return {
    inputTokens: incoming.inputTokens ?? base.inputTokens,
    outputTokens: incoming.outputTokens ?? base.outputTokens,
    cacheReadTokens: incoming.cacheReadTokens ?? base.cacheReadTokens,
    cacheCreationTokens: incoming.cacheCreationTokens ?? base.cacheCreationTokens,
  };
}

/**
 * Extract token counts from a CLI usage object. The CLI uses snake_case
 * (matching the underlying Anthropic API) for input_tokens, output_tokens,
 * cache_read_input_tokens, cache_creation_input_tokens; we surface camelCase
 * to TypeScript callers.
 */
function extractUsage(raw: any): CliUsage {
  if (!raw || typeof raw !== 'object') return {};
  const num = (v: any): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
  return {
    inputTokens: num(raw.input_tokens),
    outputTokens: num(raw.output_tokens),
    cacheReadTokens: num(raw.cache_read_input_tokens),
    cacheCreationTokens: num(raw.cache_creation_input_tokens),
  };
}

/**
 * Extract the per-model usage table from result.modelUsage. The CLI here uses
 * camelCase already (inputTokens, costUSD) — different from the snake_case in
 * the usage object on the same event — so we normalize both directions.
 */
function extractModelUsage(raw: any): Record<string, CliModelUsage> {
  if (!raw || typeof raw !== 'object') return {};
  const num = (v: any): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
  const out: Record<string, CliModelUsage> = {};
  for (const [model, entry] of Object.entries(raw)) {
    if (!entry || typeof entry !== 'object') continue;
    const e = entry as Record<string, any>;
    out[model] = {
      inputTokens: num(e.inputTokens),
      outputTokens: num(e.outputTokens),
      cacheReadTokens: num(e.cacheReadInputTokens),
      cacheCreationTokens: num(e.cacheCreationInputTokens),
      costUsd: num(e.costUSD),
    };
  }
  return out;
}

/**
 * Signature-match the CLI's content-policy refusal output. The CLI emits the
 * refusal as a result event carrying stop_reason=refusal plus Usage-Policy /
 * cyber wording (on stdout NDJSON, sometimes echoed to stderr). Only consulted
 * when the process already exited non-zero, so a successful pass whose findings
 * happen to mention these phrases is never misclassified.
 */
function isContentRefusalText(text: string): boolean {
  if (!text) return false;
  return /"stop_reason"\s*:\s*"refusal"/i.test(text)
    || /blocked under Anthropic'?s Usage Policy/i.test(text)
    || /violative\s+\S+\s+content/i.test(text)
    || /Cyber Verification Program/i.test(text);
}

/**
 * Clear, actionable message for a content-policy refusal — deliberately NOT the
 * generic "is the CLI installed?" text, because nothing is wrong with the setup.
 */
function buildContentRefusalMessage(): string {
  return [
    "Anthropic's Usage Policy blocked this pass as security-sensitive (“cyber”) content.",
    'This is NOT a setup, auth, or network problem — the Claude CLI is working normally. It happens when',
    'the reviewed code concentrates exploit-level detail or committed secrets (common in security reviews,',
    'especially the self-critique pass, which aggregates every finding).',
    'The pass was skipped automatically; the rest of the review continued.',
    'Reduce recurrence by excluding secret-bearing files (claudeReviewer.contextExcludeGlobs, e.g. **/.env*),',
    'or request an adjustment via Anthropic’s Cyber Verification Program (https://claude.com/form/cyber-use-case).',
  ].join('\n');
}

/**
 * Builds a useful failure message when the CLI exits non-zero.
 *
 * The CLI's real failure reason (SSL/proxy errors, auth refresh, rate limits,
 * etc.) is emitted as JSON events on stdout — not stderr. Without surfacing
 * those, the user sees "Stderr:\n" with nothing after it and a misleading
 * "is it installed?" hint. This collects the actual signals.
 */
function buildFailureMessage(
  cliPath: string,
  code: number | null,
  stderr: string,
  diagnostics: string[],
  rawOutput: string,
): string {
  const parts: string[] = [`Claude CLI exited ${code}.`];

  const stderrTail = stderr.trim();
  if (stderrTail) parts.push(`Stderr:\n${stderrTail.slice(-2000)}`);

  if (diagnostics.length > 0) {
    // Keep the last few — for retry loops the final attempt is the most
    // informative, and earlier ones are usually duplicates.
    const tail = diagnostics.slice(-5).join('\n');
    parts.push(`Diagnostics from stdout:\n${tail}`);
  } else if (!stderrTail && rawOutput.trim()) {
    // No structured diagnostics and no stderr — fall back to the raw stdout
    // tail so the user has *something* to look at.
    parts.push(`Raw stdout tail:\n${rawOutput.slice(-1500)}`);
  }

  parts.push(
    `Is '${cliPath}' installed and authenticated? Try running it once in a terminal.`,
  );
  return parts.join('\n\n');
}

/**
 * Interprets a single NDJSON event from `claude --output-format stream-json`.
 *
 * Routes assistant text into the right sink. The CALLER then picks the source
 * of truth (result > assistant > stream) — this function never combines them,
 * which is what caused the duplication bug.
 *
 * Event shapes we care about:
 *
 *   { type: "system", subtype: "init", ... }                          -> startup
 *   { type: "stream_event", event: { type: "message_start", ... } }   -> message begin
 *   { type: "stream_event", event: { type: "content_block_delta",
 *                                    delta: { type: "text_delta", text: "..." } } }
 *   { type: "stream_event", event: { type: "message_delta", usage } }
 *   { type: "assistant", message: { content: [{ type:"text", text:"..." }] } }
 *   { type: "result", subtype: "success", result: "...", usage: ... }
 *   { type: "result", subtype: "error_*", ... }
 */
function handleStreamEvent(evt: any, opts: CliRunOptions, sinks: TextSinks): void {
  const out = opts.onStdout;
  if (!evt || typeof evt !== 'object') return;

  if (evt.type === 'system' && evt.subtype === 'init') {
    out?.(`◇ session ready (model: ${evt.model || 'default'})`);
    return;
  }

  // The CLI emits api_retry events on stdout when the underlying request fails
  // (SSL/proxy issues, transient network errors, auth refresh). Capture them so
  // a final non-zero exit isn't a mystery.
  if (evt.type === 'system' && evt.subtype === 'api_retry') {
    const attempt = evt.attempt ?? '?';
    const max = evt.max_retries ?? '?';
    const reason = evt.error || evt.error_status || 'unknown';
    const msg = `api_retry attempt=${attempt}/${max} reason=${reason}`;
    sinks.addDiagnostic(msg);
    sinks.recordRetry();
    out?.(`↻ ${msg}`);
    return;
  }

  if (evt.type === 'stream_event' && evt.event) {
    const inner = evt.event;
    if (inner.type === 'message_start') {
      out?.('◇ message_start');
      return;
    }
    if (inner.type === 'content_block_start') {
      const kind = inner.content_block?.type;
      if (kind === 'thinking') out?.('… thinking');
      else if (kind === 'text') out?.('▸ writing response');
      else if (kind === 'tool_use') {
        const name = inner.content_block?.name ?? '?';
        const input = inner.content_block?.input;
        const hint = input ? truncate(typeof input === 'string' ? input : JSON.stringify(input), 120) : '';
        out?.(`⚙ tool: ${name}${hint ? ' · ' + hint : ''}`);
        sinks.recordTool({ name });
      }
      return;
    }
    if (inner.type === 'content_block_delta' && inner.delta?.type === 'input_json_delta') {
      const j = inner.delta.partial_json;
      if (typeof j === 'string' && j.length > 0 && j.length < 200) out?.(`  ${truncate(j, 120)}`);
      return;
    }
    if (inner.type === 'content_block_delta' && inner.delta) {
      if (inner.delta.type === 'text_delta' && typeof inner.delta.text === 'string') {
        sinks.appendStream(inner.delta.text);
        out?.(inner.delta.text);
        return;
      }
      if (inner.delta.type === 'thinking_delta' && typeof inner.delta.thinking === 'string') {
        const t = inner.delta.thinking;
        if (t.length > 0) out?.(`… ${truncate(t, 200)}`);
        return;
      }
    }
    if (inner.type === 'message_delta' && inner.usage) {
      const u = inner.usage;
      // Show the full input picture: fresh input + cache reads + cache creation.
      // Reporting only input_tokens makes cached runs look ~6 tokens of input
      // which is misleading — the model actually saw much more, just cached.
      const cacheRead = u.cache_read_input_tokens;
      const cacheCreate = u.cache_creation_input_tokens;
      const cacheParts: string[] = [];
      if (typeof cacheRead === 'number' && cacheRead > 0) cacheParts.push(`cache_read=${cacheRead}`);
      if (typeof cacheCreate === 'number' && cacheCreate > 0) cacheParts.push(`cache_create=${cacheCreate}`);
      const cacheStr = cacheParts.length > 0 ? ` ${cacheParts.join(' ')}` : '';
      out?.(`◇ usage: in=${u.input_tokens ?? '?'} out=${u.output_tokens ?? '?'}${cacheStr}`);
      sinks.recordStreamUsage(extractUsage(u));
      return;
    }
    if (inner.type === 'message_stop') {
      out?.('◇ message complete');
      return;
    }
    return;
  }

  if (evt.type === 'assistant' && evt.message?.content) {
    // Full assistant message in one shot — accumulate into the assistant sink.
    let combined = '';
    for (const part of evt.message.content) {
      if (part?.type === 'text' && typeof part.text === 'string') {
        combined += part.text;
      }
    }
    if (combined) sinks.setAssistant(combined);
    return;
  }

  if (evt.type === 'result') {
    // The result event carries the canonical end-of-run usage in either shape:
    //   { type: 'result', usage: {...} }                  // older CLI
    //   { type: 'result', message: { usage: {...} } }    // newer CLI nests it
    // Record whichever appears; mergeUsage handles missing fields gracefully.
    if (evt.usage) sinks.recordResultUsage(extractUsage(evt.usage));
    if (evt.message?.usage) sinks.recordResultUsage(extractUsage(evt.message.usage));
    // total_cost_usd is the CLI's own price calculation across all models the
    // run touched (Haiku for routing, Opus for the visible response). Trust it
    // rather than maintaining our own per-token price table — the CLI knows
    // its own pricing better than we ever will.
    if (typeof evt.total_cost_usd === 'number' && Number.isFinite(evt.total_cost_usd)) {
      sinks.recordCost(evt.total_cost_usd);
    }
    if (evt.modelUsage && typeof evt.modelUsage === 'object') {
      sinks.recordModelUsage(extractModelUsage(evt.modelUsage));
    }
    if (evt.subtype === 'success' && typeof evt.result === 'string') {
      sinks.setResult(evt.result);
    } else if (evt.subtype && evt.subtype !== 'success') {
      const detail = evt.error || evt.message || evt.result || '';
      const msg = detail ? `result ${evt.subtype}: ${truncate(String(detail), 400)}` : `result ${evt.subtype}`;
      sinks.addDiagnostic(msg);
      out?.(`✗ ${msg}`);
    }
    // validated structured output. The field name is documented as
    // structured_output (snake_case). Older CLI versions never set it, so
    // absence is meaningful — callers should fall back to parsing text.
    if (evt.structured_output !== undefined && evt.structured_output !== null) {
      sinks.setStructuredOutput(evt.structured_output);
      out?.('◇ structured_output validated against schema');
    }
  }
}

function truncate(s: string, n: number): string {
  if (s.length <= n) return s;
  return s.slice(0, n) + '…';
}
