import { ConflictException } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { KpiAssignment, KpiTargetRevision } from './kpi.entities';
import { Scorecard, ScorecardVersion } from './scorecard.entities';

export function lockScorecardPeriod(
  manager: EntityManager,
  companyId: number,
  periodId: number,
) {
  return manager.query(
    'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
    [`kpi-scorecards:${companyId}:${periodId}`],
  );
}

export async function draftScorecardReplacements(
  manager: EntityManager,
  originalId: number,
  replacement: KpiAssignment,
  actorId: number,
) {
  const { companyId, periodId, id } = replacement;
  const cards = await manager
    .getRepository(Scorecard)
    .createQueryBuilder('card')
    .where(
      "card.company_id = :companyId AND card.period_id = :periodId AND card.status <> 'archived'",
      { companyId, periodId },
    )
    .andWhere(
      `EXISTS (SELECT 1 FROM phase2_scorecard_versions version
      WHERE version.company_id = card.company_id AND version.scorecard_id = card.id
      AND version.entries @> :entry::jsonb)`,
      { entry: JSON.stringify([{ assignmentId: originalId }]) },
    )
    .orderBy('card.id')
    .setLock('pessimistic_write')
    .getMany();
  if (!cards.length) return;

  const target = await manager.findOne(KpiTargetRevision, {
    where: { companyId, assignmentId: id },
    order: { revision: 'DESC' },
  });
  if (!target)
    throw new ConflictException(
      'The replacement assignment has no target revision.',
    );

  for (const card of cards) {
    const current = await manager.findOneOrFail(ScorecardVersion, {
      where: { companyId, scorecardId: card.id },
      order: { version: 'DESC' },
    });
    if (!current.entries.some((entry) => entry.assignmentId === originalId))
      continue;
    const entries = current.entries.map((entry) =>
      entry.assignmentId === originalId
        ? {
            ...entry,
            assignmentId: id,
            definitionVersionId: replacement.definitionVersionId,
            targetRevisionId: target.id,
          }
        : entry,
    );
    if (current.publishedAt) {
      const { name, description, mode, policyVersionId } = current;
      await manager.save(ScorecardVersion, {
        companyId,
        scorecardId: card.id,
        version: current.version + 1,
        entries,
        name,
        description,
        mode,
        policyVersionId,
        publishedAt: null,
        createdBy: actorId,
      });
    } else {
      await manager.update(
        ScorecardVersion,
        { companyId, id: current.id },
        { entries },
      );
    }
    if (card.status !== 'draft')
      await manager.update(
        Scorecard,
        { companyId, id: card.id },
        { status: 'draft' },
      );
  }
}
