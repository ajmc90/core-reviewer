import { CliResult } from '../../claude/cliClient';
import { PassName } from '../events';
import { OrchestratorDeps } from './types';
import { SessionState, getSessionForPass, markSessionInitialized, resetSession } from './sessionManager';
import { schemaForPass } from '../../claude/schemas';
import { STABLE_SYSTEM_PROMPT_SUFFIX } from '../../claude/prompts/system';

/**
 * Wrappers around the raw CLI client that add per-pass instrumentation: text
 * log line (existing), stderr forwarding, and stdout chunks routed to the
 * panel's live log. They return the full CliResult so callers also get usage
 * tokens, tools invoked, and api retries for telemetry.
 *
 * Sessions: when deps.sessions is set, each call resolves which session it
 * belongs to via `getSessionForPass`. The resolution depends on the configured
 * scope ('all' | 'within-phase' | 'off') and on whether the pass uses tools
 * (structural lives alone because changing tools invalidates the prompt cache).
 * The first call on a given session uses --session-id; subsequent calls use
 * --resume. See SessionReuseScope for the trade-offs.
 */
export async function runCliWithTools(
  deps: OrchestratorDeps,
  prompt: string,
  pass: PassName,
  allowedTools: string[],
): Promise<CliResult> {
  const session = getSessionForPass(deps.sessions, pass, /* withTools */ true);
  return runWithSession(deps, prompt, pass, session, allowedTools);
}

export async function runCli(deps: OrchestratorDeps, prompt: string, pass: PassName): Promise<CliResult> {
  const session = getSessionForPass(deps.sessions, pass, /* withTools */ false);
  return runWithSession(deps, prompt, pass, session);
}

/**
 * Core runner that handles session lifecycle + the one-shot retry when
 * --resume fails because the prior session was lost (CLI restart, expiry,
 * etc.). When the retry happens, we reset the session and try again as a
 * fresh --session-id — that call pays for cache_creation but the review
 * succeeds.
 */
async function runWithSession(
  deps: OrchestratorDeps,
  prompt: string,
  pass: PassName,
  session: SessionState | undefined,
  allowedTools?: string[],
): Promise<CliResult> {
  try {
    return await invokeCli(deps, prompt, pass, session, allowedTools, /* isRetry */ false);
  } catch (err: any) {
    const msg = err?.message ?? String(err);
    const isResumeFailure =
      session?.initialized &&
      (/session.*not found/i.test(msg) ||
        /session.*expired/i.test(msg) ||
        /resume.*failed/i.test(msg) ||
        /no such session/i.test(msg));
    if (!isResumeFailure) throw err;
    deps.log(`[claude:${pass}] resume of session ${session!.sessionId} failed (${msg}); retrying with fresh session`);
    resetSession(session!);
    return await invokeCli(deps, prompt, pass, session, allowedTools, /* isRetry */ true);
  }
}

async function invokeCli(
  deps: OrchestratorDeps,
  prompt: string,
  pass: PassName,
  session: SessionState | undefined,
  allowedTools: string[] | undefined,
  isRetry: boolean,
): Promise<CliResult> {
  const events = deps.events;
  // pick the schema for this pass if the user opted into structured
  // outputs. consolidation has no schema (no CLI call); other unknown pass
  // names degrade to text mode safely.
  const jsonSchema = deps.useJsonSchema === true ? schemaForPass(pass) : undefined;
  // when the cache-friendly system prompt flag is on, append the
  // stable suffix (role + style rules) to the CLI's system prompt and
  // strip dynamic sections (working-dir/env/memory) so the cache key
  // doesn't depend on per-machine state. The variable preamble (project
  // ctx + depth) stays in the user prompt where it belongs.
  const useCacheFriendly = deps.cacheFriendlySystemPrompt === true;
  const r = await deps.cli.run(prompt, {
    cwd: deps.workspaceRoot,
    model: deps.model,
    timeoutMs: deps.cliTimeoutMs ?? 600000,
    allowedTools,
    sessionId: session?.sessionId,
    resume: session ? session.initialized : false,
    jsonSchema,
    appendSystemPrompt: useCacheFriendly ? STABLE_SYSTEM_PROMPT_SUFFIX : undefined,
    excludeDynamicSystemPromptSections: useCacheFriendly,
    onStderr: (s) => {
      deps.log(`[claude:${pass}:stderr] ${s.trim()}`);
      events?.emit({ kind: 'log', level: 'warn', message: s.trim(), at: Date.now() });
    },
    onStdout: (s) => {
      events?.emit({ kind: 'passOutput', pass, chunk: s, at: Date.now() });
    },
    signal: deps.token,
  });
  if (session) markSessionInitialized(session);
  // Surface the input bucket breakdown so the gap between "prompt size" and
  // "effective input the model actually processed" is visible in the log.
  // The transcript-growth pattern under --resume is invisible if we only log
  // r.text.length; the cache_read column is the signal that the prior turns
  // were re-presented.
  const u = r.usage;
  const inHint = `in=${u.inputTokens ?? 0} cache_read=${u.cacheReadTokens ?? 0} cache_create=${u.cacheCreationTokens ?? 0} out=${u.outputTokens ?? 0}`;
  const sessionHint = session ? ` session=${session.sessionId.slice(0, 8)}${session.initialized ? ':resume' : ':init'}` : ' session=none';
  const toolsHint = allowedTools && allowedTools.length > 0 ? ` tools=${allowedTools.join(',')}` : '';
  const retryHint = isRetry ? ' [retried after resume failure]' : '';
  // surface whether the parser will use validated structured_output
  // or fall back to text. Useful when debugging schema mismatch (validation
  // failed → CLI returned text) vs success (validation passed → object).
  const schemaHint = jsonSchema
    ? (r.structuredOutput !== undefined ? ' schema=ok' : ' schema=requested-but-absent')
    : '';
  // feed the accumulator so we can derive schemaSuccessRate at end-of-run.
  if (jsonSchema && deps.metricsAccumulator) {
    const acc = deps.metricsAccumulator as { recordSchemaAttempt?: (s: boolean) => void };
    acc.recordSchemaAttempt?.(r.structuredOutput !== undefined);
  }
  deps.log(`[claude:${pass}] ${r.text.length} chars in ${r.durationMs}ms ${inHint}${sessionHint}${toolsHint}${retryHint}${schemaHint}`);
  return r;
}
