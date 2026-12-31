type EvaluationScorecard = {
  currentVersion?: { publishedAt?: unknown; mode: string } | null;
  period?: { id: number } | null;
  overallScore: string | null;
  missingAssignmentIds: number[];
  entries: { required: boolean; status: string }[];
};

export function isEvaluationScorecardReady(
  card: EvaluationScorecard,
  periodId?: number,
): boolean {
  return (
    !!card.currentVersion?.publishedAt &&
    (periodId === undefined || card.period?.id === periodId) &&
    (card.currentVersion.mode !== 'weighted' || card.overallScore !== null) &&
    card.missingAssignmentIds.length === 0 &&
    card.entries.every((entry) => !entry.required || entry.status === 'scored')
  );
}
