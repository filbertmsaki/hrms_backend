import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  ensurePermissions,
  grantPermissionsToSystemRoles,
  removePermissions,
} from '../migration-helpers/role-permission-grants';

const permissions = [
  {
    name: 'recruitment:manage',
    displayName: 'Manage recruitment',
    description:
      'Manage recruitment requests and candidates throughout the company',
  },
];
const grants = {
  COMPANY_ADMIN: ['recruitment:manage'],
  HR_ADMIN: ['recruitment:manage'],
  HR_OFFICER: ['recruitment:manage'],
};

export class GrantRecruitmentManage1798400000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await ensurePermissions(queryRunner, permissions);
    await grantPermissionsToSystemRoles(queryRunner, grants);
  }
  async down(queryRunner: QueryRunner): Promise<void> {
    await removePermissions(
      queryRunner,
      permissions.map((permission) => permission.name),
    );
  }
}
