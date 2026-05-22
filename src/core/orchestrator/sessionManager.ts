import { randomUUID } from 'crypto';
import { PassName } from '../events';

/**
 * Tracks lifecycle of a single Claude CLI session that is reused across
 * multiple pass invocations to share prompt-cache hits.
 *
 * `initialized` flips to true after the first successful CLI call so the
 * next call switches from --session-id to --resume. Failures leave it false
 * so the next attempt creates a fresh session (avoids stuck-with-corrupted-id
 * states).
 */
export interface SessionState {
  sessionId: string;
  initialized: boolean;
}

export function createSession(): SessionState {
  return { sessionId: randomUUID(), initialized: false };
}

/**
 * Controls how broadly a single session is reused across passes.
 *
 * - 'all'          — legacy: one session for every prompt-only pass + one for
 *                    the structural pass. Maximum cache sharing, but the
 *                    transcript grows unbounded so effective input tokens
 *                    counted per pass scale ~O(n²) with the number of passes.
 *                    A 9-pass review can multiply the reported token count by
 *                    5-7× over the single-pass prompt size.
 *
 * - 'within-phase' — fresh session per phase boundary (discovery, specialists,
 *                    consolidation, completeness, critique, summary). Passes
 *                    within a phase share cache; the transcript can't accumulate
 *                    across phases. Typical reviews count 40-60% fewer tokens.
 *
 * - 'off'          — every pass is independent: no --session-id, no --resume,
 *                    no prompt-cache sharing. Highest USD cost per pass but
 *                    the simplest mental model.
 */
export type SessionReuseScope = 'all' | 'within-phase' | 'off';

/**
 * Logical phase a pass belongs to. Mirrors the phase boundaries the
 * orchestrator emits to the panel (phaseStart events).
 */
export type PassPhase = 'discovery' | 'specialists' | 'completeness' | 'critique' | 'summary';

/**
 * Mapping from PassName to its logical phase, used by within-phase scoping.
 */
export function phaseForPass(pass: PassName): PassPhase {
  switch (pass) {
    case 'structural':
    case 'explore':
      return 'discovery';
    case 'security':
    case 'performance':
    case 'accessibility':
    case 'tests':
      return 'specialists';
    case 'gaps':
    case 'permute':
      return 'completeness';
    case 'critique':
      return 'critique';
    case 'summary':
      return 'summary';
    default:
      return 'specialists';
  }
}

/**
 * Container for the sessions used by a single review. Internally segmented by
 * (toolset, phase) so the session pointer for a pass can be looked up cheaply.
 * The shape is intentionally opaque to callers — use `getSessionForPass` to
 * read and `resetPhase` to clear.
 */
export interface ReviewSessions {
  scope: SessionReuseScope;
  /** Session for passes that use the file-system tools (structural). */
  withTools: SessionState;
  /** Session for prompt-only passes when scope='all'. */
  noTools: SessionState;
  /** Per-phase prompt-only sessions when scope='within-phase'. */
  perPhase: Map<PassPhase, SessionState>;
}

export function createReviewSessions(scope: SessionReuseScope = 'within-phase'): ReviewSessions {
  return {
    scope,
    withTools: createSession(),
    noTools: createSession(),
    perPhase: new Map(),
  };
}

/**
 * Get the session a pass should use, or undefined when scope='off' (callers
 * then invoke the CLI without --session-id at all).
 */
export function getSessionForPass(
  sessions: ReviewSessions | undefined,
  pass: PassName,
  withTools: boolean,
): SessionState | undefined {
  if (!sessions) return undefined;
  if (sessions.scope === 'off') return undefined;
  if (withTools) return sessions.withTools;
  if (sessions.scope === 'all') return sessions.noTools;
  // within-phase: lazy-create one session per phase the first time a pass in
  // that phase asks for it.
  const phase = phaseForPass(pass);
  let s = sessions.perPhase.get(phase);
  if (!s) {
    s = createSession();
    sessions.perPhase.set(phase, s);
  }
  return s;
}

/**
 * Mark a session as initialized after a successful CLI call.
 */
export function markSessionInitialized(session: SessionState): void {
  session.initialized = true;
}

/**
 * Reset a session to uninitialized — call this when --resume fails (session
 * expired or corrupted). The next call will create a fresh session, losing
 * cache reuse for that one call but recovering the review.
 */
export function resetSession(session: SessionState): void {
  session.sessionId = randomUUID();
  session.initialized = false;
}
