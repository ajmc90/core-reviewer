import * as vscode from 'vscode';
import { Finding } from '../../types';

export function tagPass(findings: Finding[], pass: Finding['pass']): void {
  for (const f of findings) f.pass = pass;
}

export function stripIdForPrompt(f: Finding): any {
  const { id, dismissed, ...rest } = f;
  return rest;
}

/**
 * aggressively-pruned view of a finding for critique's input. Critique
 * decides keep/drop/merge/revise based on: file, range, severity, category,
 * title, description, reasoning, evidence, confidence. Everything else
 * (questionsRaised, alternativesConsidered, relatedFiles, suggestedFix,
 * translations, dismiss/silence metadata) is dead weight for that decision
 * and inflates the prompt by tens of KB on reviews with many fixes.
 *
 * Keeps extendsFinding/relationship so critique can honor declared
 * relationships when reconciling clusters.
 */
export function stripFindingForCritique(f: Finding): {
  file: string;
  range: { startLine: number; endLine: number };
  severity: Finding['severity'];
  category: Finding['category'];
  title: string;
  description: string;
  reasoning: string;
  evidence: string[];
  confidence: 'high' | 'medium' | 'low';
  pass: Finding['pass'];
  extendsFinding?: string;
  relationship?: Finding['relationship'];
} {
  return {
    file: f.file,
    range: { startLine: f.range.startLine, endLine: f.range.endLine },
    severity: f.severity,
    category: f.category,
    title: f.title,
    description: f.description,
    reasoning: f.reasoning,
    evidence: f.evidence,
    confidence: f.confidence,
    pass: f.pass,
    ...(f.extendsFinding ? { extendsFinding: f.extendsFinding } : {}),
    ...(f.relationship ? { relationship: f.relationship } : {}),
  };
}

export function report(
  p: vscode.Progress<{ message?: string; increment?: number }> | undefined,
  log: (m: string) => void,
  message: string,
  increment: number,
): void {
  p?.report({ message, increment });
  log(message);
}

export function checkCancel(token: vscode.CancellationToken | undefined): void {
  if (token?.isCancellationRequested) throw new Error('Cancelled');
}
