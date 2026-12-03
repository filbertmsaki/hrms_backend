import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import {
  IsInt,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
} from 'class-validator';
import { DataSource } from 'typeorm';

type PolicyKind = 'privacy' | 'terms';
type PolicyRow = {
  id: number;
  revision: number;
  body: string;
  published_at: Date | null;
};

export class SavePolicyDraftDto {
  @IsString()
  @Matches(/\S/)
  @MaxLength(60000)
  body: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  draft_id?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  revision?: number;
}

export class PublishPolicyDto {
  @IsInt()
  @Min(1)
  draft_id: number;

  @IsInt()
  @Min(1)
  revision: number;

  @IsString()
  @Matches(/\S/)
  @MaxLength(500)
  approval_reference: string;
}

export function policyKind(kind: string): PolicyKind {
  if (kind === 'privacy' || kind === 'terms') return kind;
  throw new BadRequestException('Choose privacy or terms.');
}

@Injectable()
export class PublicPoliciesService {
  constructor(private readonly db: DataSource) {}

  async published(kind: PolicyKind) {
    const [record]: PolicyRow[] = await this.db.query(
      `SELECT id, body, published_at FROM installation_public_policies WHERE kind=$1 AND published_at IS NOT NULL
       ORDER BY published_at DESC, id DESC LIMIT 1`,
      [kind],
    );
    return record
      ? {
          version: record.id,
          text: record.body,
          published_at: record.published_at,
        }
      : null;
  }

  async workspace(kind: PolicyKind) {
    const [draft] = await this.db.query<
      (Pick<PolicyRow, 'id' | 'revision' | 'body'> & { updated_at: Date })[]
    >(
      'SELECT id, revision, body, updated_at FROM installation_public_policies WHERE kind=$1 AND published_at IS NULL',
      [kind],
    );
    const publications = await this.db.query<
      {
        id: number;
        published_at: Date;
        approval_reference: string;
        published_by_name: string | null;
      }[]
    >(
      `SELECT policy.id, policy.published_at, policy.approval_reference,
         nullif(concat_ws(' ', publisher.first_name, publisher.last_name), '') AS published_by_name
       FROM installation_public_policies policy LEFT JOIN users publisher ON publisher.id=policy.published_by
       WHERE policy.kind=$1 AND policy.published_at IS NOT NULL
       ORDER BY policy.published_at DESC, policy.id DESC LIMIT 100`,
      [kind],
    );
    return {
      draft: draft ?? null,
      published: await this.published(kind),
      publications,
    };
  }

  async save(kind: PolicyKind, userId: number, dto: SavePolicyDraftDto) {
    await this.db.transaction(async (manager) => {
      await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        `hrms.public-policy.${kind}`,
      ]);
      const [draft]: PolicyRow[] = await manager.query(
        'SELECT id, revision FROM installation_public_policies WHERE kind=$1 AND published_at IS NULL',
        [kind],
      );
      if (draft?.id !== dto.draft_id || draft?.revision !== dto.revision) {
        throw new ConflictException(
          'The draft changed. Reload it before saving.',
        );
      }
      if (draft) {
        await manager.query(
          'UPDATE installation_public_policies SET body=$2, revision=revision+1, updated_by=$3, updated_at=now() WHERE id=$1',
          [draft.id, dto.body.trim(), userId],
        );
      } else {
        await manager.query(
          'INSERT INTO installation_public_policies (kind, body, updated_by) VALUES ($1,$2,$3)',
          [kind, dto.body.trim(), userId],
        );
      }
    });
    return this.workspace(kind);
  }

  async publish(kind: PolicyKind, userId: number, dto: PublishPolicyDto) {
    await this.db.transaction(async (manager) => {
      await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        `hrms.public-policy.${kind}`,
      ]);
      const [draft]: PolicyRow[] = await manager.query(
        'SELECT id, revision FROM installation_public_policies WHERE kind=$1 AND published_at IS NULL',
        [kind],
      );
      if (
        !draft ||
        draft.id !== dto.draft_id ||
        draft.revision !== dto.revision
      ) {
        throw new ConflictException(
          'The draft changed. Reload and verify the text before publishing.',
        );
      }
      await manager.query(
        'UPDATE installation_public_policies SET published_at=now(), published_by=$2, approval_reference=$3 WHERE id=$1',
        [draft.id, userId, dto.approval_reference.trim()],
      );
    });
    return this.workspace(kind);
  }
}
