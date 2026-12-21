import { calculateEvaluationResult } from './evaluation-scoring';
import type { EvaluationTemplateVersion } from './evaluation.entities';

describe('composite appraisal scoring', () => {
  const config: EvaluationTemplateVersion['config'] = {
    requireHrReview: true,
    sectionWeights: { kpi: 60, competency: 40 },
    scale: [80, 85, 90, 100].map((value) => ({ value, label: String(value) })),
    competencies: ['technical', 'conduct', 'development'].map((code) => ({
      code,
      name: code,
    })),
    compositeRatingBands: [
      { from: 0, to: 90, label: 'Developing' },
      { from: 90, to: 100, label: 'Exceeds' },
    ],
  };
  const ratings = { technical: 85, conduct: 90, development: 80 };

  it('scores the illustrative 94% KPI and 85% competency result as 90.40%', () => {
    expect(calculateEvaluationResult(config, '94', ratings)).toMatchObject({
      score: '90.40',
      rating: 'Exceeds',
      kpiPoints: '56.4',
      competencyPoints: '34',
    });
  });

  it('weights independent assessments and keeps the score within the policy cap', () => {
    expect(
      calculateEvaluationResult(config, '125', ratings, [
        {
          weight: 25,
          ratings: { technical: 100, conduct: 100, development: 100 },
        },
      ]),
    ).toMatchObject({ score: '95.50', evaluatorWeights: [75, 25] });
  });

  it('requires complete approved scores and preserves the legacy no-composite mode', () => {
    expect(() => calculateEvaluationResult(config, null, ratings)).toThrow(
      'approved numeric KPI',
    );
    expect(() =>
      calculateEvaluationResult(config, '94', ratings, [
        { weight: 25, ratings: {} },
      ]),
    ).toThrow('approved rating');
    expect(
      calculateEvaluationResult(
        { ...config, compositeRatingBands: undefined },
        '94',
        ratings,
      ),
    ).toBeNull();
  });
});
