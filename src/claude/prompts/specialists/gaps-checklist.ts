/**
 * Gaps checklist parameterized by which specialists ran.
 *
 * The original gaps prompt asked 10+ questions, several of which were
 * dominion of dedicated specialists (security, accessibility, tests,
 * performance). When those specialists were enabled, gaps reliably
 * produced findings that duplicated specialist findings — the anti-dup
 * block reduced but didn't eliminate the noise.
 *
 * Solution: drop questions whose answers would belong to an active
 * specialist. The "gaps" lens then keeps its unique value (docs,
 * migrations, env vars, etc.) without competing.
 */

export interface GapsChecklistOpts {
  excludeSecurity: boolean;
  excludeAccessibility: boolean;
  excludeTests: boolean;
  excludePerformance: boolean;
}

interface ChecklistItem {
  /** Top-level question the model should ask itself for each change. */
  question: string;
  /** Sub-prompts after "Then:" that elaborate what to look for. */
  followUps: string[];
  /**
   * If set, this item is excluded from the checklist when the named
   * specialist is active. null means "always include" (truly gaps-only
   * concerns the model can't pick up elsewhere).
   */
  excludedBy: keyof GapsChecklistOpts | null;
}

const ALL_ITEMS: ChecklistItem[] = [
  {
    question: 'Did they add a new endpoint / API method?',
    followUps: ['client/SDK regenerated?', 'OpenAPI spec updated?', 'Postman / fixtures?'],
    excludedBy: null,
  },
  {
    question: 'Did they add a new endpoint with security implications?',
    followUps: ['Auth/permissions enforced?', 'Rate limit applied?'],
    excludedBy: 'excludeSecurity',
  },
  {
    question: 'Did they add a new database column / migration?',
    followUps: [
      'backfill plan?',
      'rollback migration?',
      'ORM models updated?',
      'read paths updated?',
      'indexes considered?',
    ],
    excludedBy: null,
  },
  {
    question: 'Did they add a new UI component?',
    followUps: [
      'storybook story?',
      'loading / error / empty states?',
      'translations?',
    ],
    excludedBy: null,
  },
  {
    question: 'Did they add a new UI component with accessibility implications?',
    followUps: ['a11y audit done by the accessibility specialist?'],
    excludedBy: 'excludeAccessibility',
  },
  {
    question: 'Did they add or modify code that should have tests?',
    followUps: ['unit/integration tests alongside?', 'edge cases covered?'],
    excludedBy: 'excludeTests',
  },
  {
    question: 'Did they add a new env var or config flag?',
    followUps: [
      'documented in README?',
      '.env.example updated?',
      'deployment manifests / CI secrets?',
      'feature-flag rollout plan?',
    ],
    excludedBy: null,
  },
  {
    question: 'Did they add a new dependency?',
    followUps: [
      'license compatible?',
      'bundle-size impact?',
      'maintained?',
      'CVEs?',
      'lock file committed?',
    ],
    excludedBy: null,
  },
  {
    question: 'Did they change error handling with observability implications?',
    followUps: [
      'logging / telemetry / metrics for the new path?',
      'user-facing message?',
      'retry/backoff?',
    ],
    excludedBy: 'excludePerformance',
  },
  {
    question: 'Did they rename / move something?',
    followUps: [
      'callers updated everywhere (grep!)?',
      'docs updated?',
      'changelog?',
    ],
    excludedBy: null,
  },
  {
    question: 'Did they add async work or a worker?',
    followUps: [
      'timeout?',
      'cancellation?',
      'idempotency?',
      'observability (trace span, metric)?',
    ],
    excludedBy: null,
  },
  {
    question: 'Did they delete code?',
    followUps: [
      'dead-code search?',
      'feature-flag cleanup?',
      'telemetry events that referenced it?',
    ],
    excludedBy: null,
  },
  {
    question: 'Did they touch auth flow?',
    followUps: ['logout/expiry path also updated?', 'audit log?'],
    excludedBy: 'excludeSecurity',
  },
];

/**
 * Render the checklist as the bullet-list block that goes into the gaps
 * prompt. Filters out items whose domain is covered by an active specialist.
 */
export function buildGapsChecklist(opts: GapsChecklistOpts): string {
  const active = ALL_ITEMS.filter((it) => !it.excludedBy || !opts[it.excludedBy]);
  return active
    .map((it) => `- ${it.question} Then: ${it.followUps.join(' ')}`)
    .join('\n');
}

/**
 * Optional note appended to the prompt explaining which domains were
 * deliberately excluded. Helps the model self-correct: even if the
 * checklist doesn't ask about (say) security, the note reinforces that
 * security is handled elsewhere — so a stray security finding from gaps
 * is something the model should reconsider.
 */
export function describeExcludedDomains(opts: GapsChecklistOpts): string {
  const excluded: string[] = [];
  if (opts.excludeSecurity) excluded.push('security');
  if (opts.excludeAccessibility) excluded.push('accessibility');
  if (opts.excludeTests) excluded.push('test coverage');
  if (opts.excludePerformance) excluded.push('performance / observability');
  if (excluded.length === 0) return '';
  return `[Note: ${excluded.join(', ')} ${excluded.length === 1 ? 'is' : 'are'} covered by dedicated specialist pass${excluded.length === 1 ? '' : 'es'}. Skip findings that belong to those domains — emit only gaps the specialists wouldn't catch (missing docs, migration rollbacks, undocumented env vars, etc.).]`;
}

/**
 * Snapshot useful for devDiagnostics — shows which items were kept and
 * which were dropped, given the active specialists.
 */
export function diagnoseChecklist(opts: GapsChecklistOpts): {
  kept: string[];
  dropped: { question: string; reason: keyof GapsChecklistOpts }[];
} {
  const kept: string[] = [];
  const dropped: { question: string; reason: keyof GapsChecklistOpts }[] = [];
  for (const it of ALL_ITEMS) {
    if (it.excludedBy && opts[it.excludedBy]) {
      dropped.push({ question: it.question, reason: it.excludedBy });
    } else {
      kept.push(it.question);
    }
  }
  return { kept, dropped };
}
