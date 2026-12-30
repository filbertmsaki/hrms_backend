import { ForbiddenException } from '@nestjs/common';
import type { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import { EvaluationEvent, PerformanceEvaluation } from './evaluation.entities';
import { EvaluationService } from './evaluation.service';
import { TrainingProgram } from '../training/training.entity';

describe('Evaluation development training programs', () => {
  const actor = { companyId: 7 } as AuthenticatedUser;
  const evaluation = {
    id: 42,
    companyId: 7,
    status: 'finalized',
  } as PerformanceEvaluation;

  function subject(role: 'employee' | 'manager' | 'hr') {
    const query = jest
      .fn()
      .mockResolvedValue([
        { id: 5, code: 'SAFETY', title: 'Safety training', revision: 2 },
      ]);
    const events = [
      {
        id: 11,
        action: 'PROPOSE_PLAN',
        details: { notes: 'Complete training', trainingProgramId: 5 },
      },
      { id: 12, action: 'APPROVE_PLAN', details: { relatedId: 11 } },
    ];
    const getRepository = jest.fn((entity: unknown) => ({
      findBy: jest.fn().mockResolvedValue(
        entity === EvaluationEvent
          ? events
          : entity === TrainingProgram
            ? [
                {
                  id: 5,
                  code: 'SAFETY',
                  title: 'Safety training',
                  revision: 2,
                },
              ]
            : [],
      ),
    }));
    const service = Object.assign(Object.create(EvaluationService.prototype), {
      row: jest.fn().mockResolvedValue({ row: evaluation, role }),
      mayReadHrNotes: jest.fn().mockResolvedValue(false),
      db: { query, getRepository },
    }) as EvaluationService;
    return { service, query, getRepository };
  }

  it('limits program search to the evaluation company and the current effective revision', async () => {
    const { service, query } = subject('manager');
    const result = await service.developmentPrograms(actor, 42, ' safety ');
    expect(result).toEqual([
      { id: 5, code: 'SAFETY', title: 'Safety training', revision: 2 },
    ]);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('LIMIT 20'), [
      7,
      expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      'safety',
    ]);
    expect(query.mock.calls[0][0]).toContain('DISTINCT ON (code)');
  });

  it('does not expose the reviewer program chooser to employees', async () => {
    const { service, query } = subject('employee');
    await expect(service.developmentPrograms(actor, 42)).rejects.toThrow(
      ForbiddenException,
    );
    expect(query).not.toHaveBeenCalled();
  });

  it('shows an approved plan to the employee with its program name', async () => {
    const { service } = subject('employee');
    const history = await service.developmentHistory(actor, 42);
    expect(history.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: 'PROPOSE_PLAN',
          details: expect.objectContaining({
            trainingProgramName: 'Safety training (SAFETY · v2)',
          }),
        }),
      ]),
    );
  });
});
