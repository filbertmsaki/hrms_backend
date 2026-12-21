import { ConflictException } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { EvaluationTemplateVersion } from './evaluation.entities';

export function calculateEvaluationResult(
  config: EvaluationTemplateVersion['config'],
  kpiScore: string | null,
  assessment: unknown,
  additional: Array<{ weight: number; ratings: unknown }> = [],
  exemptions: Record<string, string> = {},
) {
  const { sectionWeights, compositeRatingBands } = config;
  if (!sectionWeights || !compositeRatingBands?.length) return null;

  if (sectionWeights.kpi > 0 && kpiScore === null) {
    throw new ConflictException(
      'An approved numeric KPI score is required for the composite appraisal.',
    );
  }
  const kpi = sectionWeights.kpi > 0 ? new Decimal(kpiScore!) : null;
  if (kpi && !kpi.isFinite())
    throw new ConflictException('The KPI score is invalid.');

  const scale = config.scale.map(({ value }) => value);
  const scaleMaximum = Math.max(...scale);
  const ratingsOf = (ratings: unknown) =>
    typeof ratings === 'object' && ratings !== null
      ? (ratings as Record<string, unknown>)
      : {};
  const additionalWeight = additional.reduce(
    (sum, { weight }) => sum.plus(weight),
    new Decimal(0),
  );
  if (
    additionalWeight.gte(100) ||
    additional.some(({ weight }) => !Number.isFinite(weight) || weight <= 0)
  ) {
    throw new ConflictException(
      'Additional evaluator weights must leave a positive manager weight.',
    );
  }
  const evaluators = [
    {
      weight: new Decimal(100).minus(additionalWeight),
      ratings: ratingsOf(assessment),
    },
    ...additional.map(({ weight, ratings }) => ({
      weight: new Decimal(weight),
      ratings: ratingsOf(ratings),
    })),
  ];
  const criteria =
    sectionWeights.competency > 0
      ? config.competencies
          .filter(({ code }) => !(code in exemptions))
          .map(({ code, name, weight }) => {
            const weighted = evaluators
              .reduce((sum, evaluator) => {
                const rating = evaluator.ratings[code];
                if (typeof rating !== 'number' || !scale.includes(rating))
                  throw new ConflictException(
                    `Each evaluator must submit an approved rating for ${name}.`,
                  );
                return sum.plus(evaluator.weight.times(rating));
              }, new Decimal(0))
              .div(100);
            return {
              code,
              name,
              rating: weighted.toNumber(),
              weight: weight ?? 1,
            };
          })
      : [];
  const competency = criteria.length
    ? criteria
        .reduce(
          (sum, item) => sum.plus(new Decimal(item.rating).times(item.weight)),
          new Decimal(0),
        )
        .times(100)
        .div(
          new Decimal(scaleMaximum).times(
            criteria.reduce(
              (sum, item) => sum.plus(item.weight),
              new Decimal(0),
            ),
          ),
        )
    : null;
  if (sectionWeights.competency > 0 && !competency) {
    throw new ConflictException(
      'At least one competency is required for the composite appraisal.',
    );
  }

  const kpiContributingScore =
    kpi === null ? null : Decimal.min(100, Decimal.max(0, kpi));
  const kpiPoints = (kpiContributingScore ?? new Decimal(0))
    .times(sectionWeights.kpi)
    .div(100);
  const competencyPoints = (competency ?? new Decimal(0))
    .times(sectionWeights.competency)
    .div(100);
  const score = kpiPoints
    .plus(competencyPoints)
    .toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  const band = compositeRatingBands.find(
    ({ from, to }, index) =>
      score.gte(from) &&
      (score.lt(to) ||
        (index === compositeRatingBands.length - 1 && score.eq(to))),
  );
  if (!band)
    throw new ConflictException(
      'The composite score has no configured rating.',
    );
  return {
    score: score.toFixed(2),
    rating: band.label,
    sectionWeights,
    kpiScore: kpi?.toString() ?? null,
    kpiPoints: kpiPoints.toDecimalPlaces(8).toString(),
    competencyScore: competency?.toDecimalPlaces(8).toString() ?? null,
    competencyPoints: competencyPoints.toDecimalPlaces(8).toString(),
    competencyScaleMaximum: criteria.length ? scaleMaximum : null,
    evaluatorWeights: evaluators.map(({ weight }) => weight.toNumber()),
    exemptions,
    criteria,
  };
}
