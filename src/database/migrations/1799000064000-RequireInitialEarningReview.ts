import { MigrationInterface, QueryRunner } from 'typeorm';

export class RequireInitialEarningReview1799000064000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`ALTER TABLE salary_components
      ADD COLUMN initial_earning_review_required boolean NOT NULL DEFAULT false`);
  }

  async down(runner: QueryRunner): Promise<void> {
    const [{ used }]: { used: boolean }[] = (await runner.query(
      'SELECT EXISTS (SELECT 1 FROM salary_components WHERE initial_earning_review_required) AS used',
    )) as { used: boolean }[];
    if (used)
      throw new Error(
        'Earnings have been submitted through initial review. Use a forward migration.',
      );
    await runner.query(
      'ALTER TABLE salary_components DROP COLUMN initial_earning_review_required',
    );
  }
}
