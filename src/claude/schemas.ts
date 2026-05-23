/**
 * JSON Schemas for structured outputs.
 *
 * When claudeReviewer.useJsonSchema is on, each pass passes one of these
 * schemas to the CLI via --json-schema. The CLI's own validator retries
 * the model when output doesn't conform, so by the time we receive
 * structured_output on the result event the object is guaranteed to
 * match the shape. Callers can JSON.parse-skip and use it directly.
 *
 * Schemas mirror the runtime types in src/types.ts. When you change a
 * type — add a category, rename a field — touch the matching schema or
 * the CLI will reject the model's correct output as schema-invalid.
 *
 * Note on additionalProperties: kept loose (true / unset) so the model
 * can include fields we don't yet handle without failing validation.
 * The runtime parser ignores them. Strict mode (additionalProperties
 * false) would be a footgun whenever we evolve the schema.
 */

const SEVERITY = ['critical', 'major', 'minor', 'nit', 'praise'];
const CATEGORY = [
  'bug', 'security', 'performance', 'correctness', 'maintainability',
  'readability', 'tests', 'docs', 'style', 'architecture',
  'accessibility', 'concurrency', 'data-integrity', 'api-contract', 'other',
];
const CONFIDENCE = ['high', 'medium', 'low'];
const RELATIONSHIP = ['extends', 'contradicts', 'tightens'];

const SUGGESTED_FIX_SCHEMA = {
  type: 'object',
  properties: {
    description: { type: 'string' },
    oldString: { type: 'string' },
    newString: { type: 'string' },
    contextBefore: { type: 'string' },
    contextAfter: { type: 'string' },
    confidence: { enum: CONFIDENCE },
  },
  required: ['description', 'confidence'],
};

/**
 * Finding shape used by every pass that emits findings. adds the
 * optional extendsFinding / relationship fields. suggestedFix is optional
 * because not every finding has one; tests/gaps/permute typically don't.
 */
export const FINDING_SCHEMA = {
  type: 'object',
  properties: {
    file: { type: 'string' },
    startLine: { type: 'integer', minimum: 1 },
    endLine: { type: 'integer', minimum: 1 },
    severity: { enum: SEVERITY },
    category: { enum: CATEGORY },
    title: { type: 'string', maxLength: 200 },
    description: { type: 'string' },
    reasoning: { type: 'string' },
    questionsRaised: { type: 'array', items: { type: 'string' } },
    alternativesConsidered: { type: 'array', items: { type: 'string' } },
    evidence: { type: 'array', items: { type: 'string' } },
    confidence: { enum: CONFIDENCE },
    relatedFiles: { type: 'array', items: { type: 'string' } },
    extendsFinding: { type: 'string', pattern: '^f\\d+$' },
    relationship: { enum: RELATIONSHIP },
    relationshipReason: { type: 'string', maxLength: 320 },
    suggestedFix: SUGGESTED_FIX_SCHEMA,
  },
  required: [
    'file', 'startLine', 'endLine', 'severity', 'category',
    'title', 'description', 'reasoning', 'confidence',
  ],
};

/** Per-file change map entry — emitted by the explore pass. */
const CHANGE_MAP_ENTRY_SCHEMA = {
  type: 'object',
  properties: {
    file: { type: 'string' },
    kind: { enum: ['new-feature', 'refactor', 'bugfix', 'migration', 'config', 'deps', 'test', 'docs', 'style', 'other'] },
    blastRadius: { enum: ['local', 'module', 'cross-cutting'] },
    note: { type: 'string', maxLength: 200 },
  },
  required: ['file', 'kind', 'blastRadius'],
};

/**
 * Schema for specialist passes (security, performance, accessibility,
 * tests, gaps, permute). Returns ONLY findings — no summary, no
 * changeMap. The orchestrator computes those locally.
 */
export const FINDINGS_ONLY_SCHEMA = {
  type: 'object',
  properties: {
    findings: { type: 'array', items: FINDING_SCHEMA },
  },
  required: ['findings'],
};

/**
 * Schema for the explore pass: returns both the per-file change map
 * (consumed by every specialist via changeMapBlock) AND the initial
 * batch of findings. The "summary" key that older prompts asked for is
 * deliberately omitted — explore's summary was always discarded.
 */
export const EXPLORE_SCHEMA = {
  type: 'object',
  properties: {
    changeMap: { type: 'array', items: CHANGE_MAP_ENTRY_SCHEMA },
    findings: { type: 'array', items: FINDING_SCHEMA },
  },
  required: ['changeMap', 'findings'],
};

/**
 * Schema for the structural exploration pass. The model uses Read/Grep/
 * Glob to inspect the repo and returns a list of additional files plus
 * a free-text checklist of observed risks.
 */
export const STRUCTURAL_SCHEMA = {
  type: 'object',
  properties: {
    filesToInclude: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          reason: { type: 'string' },
          lines: { type: ['string', 'null'] },
        },
        required: ['path', 'reason'],
      },
    },
    observedRisks: { type: 'array', items: { type: 'string' } },
  },
  required: ['filesToInclude', 'observedRisks'],
};

/**
 * Schema for the critique pass — the most structured of all. Each
 * decision is a discriminated union by action: keep / drop / merge /
 * revise have different required fields, modeled via oneOf so the CLI
 * rejects partial decisions (e.g. action=revise without a revised
 * payload, which today silently degrades to keep in critiqueParser).
 */
export const CRITIQUE_SCHEMA = {
  type: 'object',
  properties: {
    decisions: {
      type: 'array',
      items: {
        oneOf: [
          {
            type: 'object',
            properties: {
              id: { type: 'string', pattern: '^f\\d+$' },
              action: { const: 'keep' },
            },
            required: ['id', 'action'],
          },
          {
            type: 'object',
            properties: {
              id: { type: 'string', pattern: '^f\\d+$' },
              action: { const: 'drop' },
              reason: { type: 'string' },
            },
            required: ['id', 'action', 'reason'],
          },
          {
            type: 'object',
            properties: {
              id: { type: 'string', pattern: '^f\\d+$' },
              action: { const: 'merge' },
              reason: { type: 'string' },
              mergeIntoId: { type: 'string' },
            },
            required: ['id', 'action', 'reason', 'mergeIntoId'],
          },
          {
            type: 'object',
            properties: {
              id: { type: 'string', pattern: '^f\\d+$' },
              action: { const: 'revise' },
              reason: { type: 'string' },
              revised: FINDING_SCHEMA,
            },
            required: ['id', 'action', 'reason', 'revised'],
          },
        ],
      },
    },
    findings: { type: 'array', items: FINDING_SCHEMA },
  },
  required: ['decisions', 'findings'],
};

/**
 * Schema for the summary pass — the simplest of all. Returns just the
 * envelope; findings array stays empty.
 */
export const SUMMARY_SCHEMA = {
  type: 'object',
  properties: {
    summary: {
      type: 'object',
      properties: {
        overallVerdict: { enum: ['block', 'needs-changes', 'approve-with-comments', 'approve', 'praise'] },
        executiveSummary: { type: 'string' },
        topConcerns: { type: 'array', items: { type: 'string' } },
        strengths: { type: 'array', items: { type: 'string' } },
        riskScore: { type: 'number', minimum: 0, maximum: 100 },
      },
      required: ['overallVerdict', 'executiveSummary', 'topConcerns', 'strengths', 'riskScore'],
    },
    findings: { type: 'array', items: FINDING_SCHEMA },
  },
  required: ['summary', 'findings'],
};

/**
 * Map pass name → its schema. Returns undefined when no schema is
 * defined for a pass (consolidation, which is local-only and never
 * touches the CLI).
 */
export function schemaForPass(pass: string): object | undefined {
  switch (pass) {
    case 'structural': return STRUCTURAL_SCHEMA;
    case 'explore':    return EXPLORE_SCHEMA;
    case 'security':
    case 'performance':
    case 'accessibility':
    case 'tests':
    case 'gaps':
    case 'permute':    return FINDINGS_ONLY_SCHEMA;
    case 'critique':   return CRITIQUE_SCHEMA;
    case 'summary':    return SUMMARY_SCHEMA;
    default:           return undefined;
  }
}
