import { MigrationInterface, QueryRunner } from 'typeorm';

export class FinalSettlementEvidence1798620000000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(
      "ALTER TYPE public.documents_entity_type_enum ADD VALUE IF NOT EXISTS 'PAYROLL_SETTLEMENT'",
    );
  }

  down(): Promise<void> {
    return Promise.reject(
      new Error('Use a forward migration to preserve settlement evidence.'),
    );
  }
}
