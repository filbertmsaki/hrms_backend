import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import { DataSource, In } from 'typeorm';
import ExcelJS from 'exceljs';
import request from 'supertest';
import type { App } from 'supertest/types';
import { spawnSync } from 'child_process';
import { Company } from '../src/modules/companies/entities/company.entity';
import { CompanyUser } from '../src/modules/companies/entities/company-user.entity';
import { CompanyUserPermission } from '../src/modules/companies/entities/company-user-permission.entity';
import { User } from '../src/modules/users/entities/user.entity';
import { UsersService } from '../src/modules/users/users.service';
import { Employee } from '../src/modules/hr/employees/entities/employee.entity';
import { EmployeeImportBatch } from '../src/modules/hr/employees/import/entities/employee-import-batch.entity';
import { EmployeeImportRow } from '../src/modules/hr/employees/import/entities/employee-import-row.entity';
import { EmployeeImportBatchStatusEnum } from '../src/modules/hr/employees/import/enums/employee-import-batch-status.enum';
import { EmployeeImportRowStatusEnum } from '../src/modules/hr/employees/import/enums/employee-import-row-status.enum';
import { Permission } from '../src/modules/permissions/entities/permission.entity';
import {
  PERMISSION_SEEDS,
  resolvePermissionScope,
} from '../src/modules/permissions/permission-catalog';
import { SecurityEvent } from '../src/modules/security/entities/security-event.entity';
import { SecurityEventType } from '../src/modules/security/enums/security-event-type.enum';
import { MailService } from '../src/modules/mail/mail.service';
import { hashPassword } from '../src/common/utils/hash.util';

const databaseName = process.env.DB_NAME ?? '';
const databaseReachable =
  databaseName.endsWith('_e2e') &&
  spawnSync(
    process.execPath,
    [
      '-e',
      `const {Client}=require('pg'); const ssl=['true','1'].includes((process.env.DB_SSL_ENABLED||'').toLowerCase()) ? {rejectUnauthorized:!['false','0'].includes((process.env.DB_SSL_REJECT_UNAUTHORIZED||'').toLowerCase())} : false; const c=new Client({host:process.env.DB_HOST||'localhost',port:Number(process.env.DB_PORT||5432),database:process.env.DB_NAME,user:process.env.DB_USERNAME||'postgres',password:process.env.DB_PASSWORD||'',ssl,connectionTimeoutMillis:2500}); c.connect().then(()=>c.end()).catch(()=>process.exit(1));`,
    ],
    { cwd: process.cwd(), env: process.env, stdio: 'ignore', timeout: 5_000 },
  ).status === 0;
if (!databaseReachable)
  console.warn(
    `Skipping imported employee first login: ${databaseName} is unreachable.`,
  );

const BLOCKED = 'You must change your temporary password before continuing.';

(databaseReachable ? describe : describe.skip)(
  'Imported employee first sign-in (PostgreSQL)',
  () => {
    jest.setTimeout(180_000);
    let app: INestApplication;
    let db: DataSource;
    let companyId: number | undefined;
    const userIds: number[] = [];
    const suffix = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
    const http = () => request(app.getHttpServer() as App);

    beforeAll(async () => {
      const { createE2eApp } = jest.requireActual<
        typeof import('./helpers/create-e2e-app')
      >('./helpers/create-e2e-app');
      app = await createE2eApp();
      db = app.get(DataSource);
      const [{ name }] = await db.query<Array<{ name: string }>>(
        'SELECT current_database() AS name',
      );
      if (!name.endsWith('_e2e')) throw new Error('Unsafe database');
      // The default Employee role needs the whole catalogue, which a migrated
      // test database may not have seeded yet.
      const grants = PERMISSION_SEEDS;
      await db
        .createQueryBuilder()
        .insert()
        .into(Permission)
        .values(
          grants.map(({ name: permission, displayName, description }) => ({
            name: permission,
            display_name: displayName,
            description,
            scope: resolvePermissionScope(permission),
            is_system_generated: true,
          })),
        )
        .orIgnore()
        .execute();
    });

    afterAll(async () => {
      try {
        if (db?.isInitialized) {
          if (companyId) await db.getRepository(Company).delete(companyId);
          if (userIds.length) {
            await db.query(
              'DELETE FROM auth_sessions WHERE user_id = ANY($1)',
              [userIds],
            );
            await db.getRepository(User).delete({ id: In(userIds) });
          }
        }
      } finally {
        await app?.close();
      }
    });

    it('lets an imported employee in with a sheet password, forces a new one, then works normally', async () => {
      const sendVerification = jest.spyOn(
        app.get(MailService),
        'sendEmailVerification',
      );
      companyId = (
        await db.getRepository(Company).save({
          name: `First login ${suffix}`,
          slug: `first-login-${suffix}`,
          status: 'active',
        })
      ).id;

      // HR user who downloads the sign-in sheet.
      const hrPassword = 'HrSheetPass123!';
      const hr = await db.getRepository(User).save({
        user_no: `FLH${suffix}`.slice(0, 20),
        first_name: 'Hr',
        last_name: 'Officer',
        email: `first-login-hr-${suffix}@example.test`,
        phone: `+255${suffix.slice(-9)}`,
        password: await hashPassword(hrPassword),
        status: 'active',
        user_type: 'COMPANY_USER',
        is_email_verified: true,
        auth_token_version: 1,
      });
      userIds.push(hr.id);
      const hrMembership = await db.getRepository(CompanyUser).save({
        company_id: companyId,
        user_id: hr.id,
        status: 'active',
        is_default: true,
      });
      for (const name of ['data_scope:company', 'employee_import:execute']) {
        const permission = await db
          .getRepository(Permission)
          .findOneByOrFail({ name });
        await db.getRepository(CompanyUserPermission).save({
          company_user_id: hrMembership.id,
          permission_id: permission.id,
        });
      }

      // The import creates the account through the real provisioning path.
      const email = `first-login-${suffix}@example.test`;
      const account = await app
        .get(UsersService)
        .ensureEmployeeImportAccount(companyId, {
          email,
          firstName: 'Neema',
          lastName: 'Imported',
          roleNames: ['EMPLOYEE'],
        });
      userIds.push(account.user.id);
      const employee = await db.getRepository(Employee).save({
        company_id: companyId,
        employee_no: `FL-${suffix}`,
        first_name: 'Neema',
        last_name: 'Imported',
        gender: 'female',
        company_user_id: account.membership.id,
      });
      const batch = await db.getRepository(EmployeeImportBatch).save({
        batchId: `IMPORT-FL-${suffix}`.slice(0, 40),
        companyId,
        previewTokenHash: 'x',
        originalFileName: 'employees.xlsx',
        fileChecksum: 'x',
        status: EmployeeImportBatchStatusEnum.COMPLETED,
        metadata: {},
      });
      await db.getRepository(EmployeeImportRow).save({
        batchId: batch.id,
        rowNumber: 2,
        rowKey: 'row-2',
        rawData: {},
        status: EmployeeImportRowStatusEnum.IMPORTED,
        createdEmployeeId: employee.id,
        createdUserId: account.user.id,
      });

      // Importing sent no verification email, and nothing marks the email verified.
      const created = await db
        .getRepository(User)
        .findOneByOrFail({ id: account.user.id });
      expect(sendVerification).not.toHaveBeenCalled();
      expect(created.email_verification_token).toBeNull();
      expect(created.is_email_verified).toBe(false);
      expect(created.email_verification_exempt_reason).toBe('EMPLOYEE_IMPORT');
      expect(created.must_set_password).toBe(true);

      const hrToken = (
        await http()
          .post('/api/auth/login')
          .send({ email: hr.email, password: hrPassword })
          .expect(201)
      ).body.access_token as string;

      const status = await http()
        .get(`/api/employees/import/${batch.batchId}/sign-in-sheet`)
        .set('Authorization', `Bearer ${hrToken}`)
        .expect(200);
      expect(status.body).toMatchObject({
        eligible_count: 1,
        last_issue: null,
      });

      // Sign-in sheet: one row, a unique strong temporary password.
      const sheet = await http()
        .post(`/api/employees/import/${batch.batchId}/sign-in-sheet`)
        .set('Authorization', `Bearer ${hrToken}`)
        .buffer(true)
        .parse((response, callback) => {
          const chunks: Buffer[] = [];
          response.on('data', (chunk: Buffer) => chunks.push(chunk));
          response.on('end', () => callback(null, Buffer.concat(chunks)));
        })
        .expect(201);
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(sheet.body as never);
      const rows = workbook.getWorksheet('Sign-in sheet')!;
      expect(rows.rowCount).toBe(2);
      expect(rows.getRow(2).getCell(3).text).toBe(email);
      const temporaryPassword = rows.getRow(2).getCell(4).text;
      expect(temporaryPassword).toMatch(/^.{12}$/);

      // The password is stored only as a hash, and never in the audit trail.
      const stored = await db.query<Array<{ password: string }>>(
        'SELECT password FROM users WHERE id = $1',
        [account.user.id],
      );
      expect(stored[0].password).not.toContain(temporaryPassword);
      const events = await db.getRepository(SecurityEvent).findBy({
        company_id: companyId,
        event_type: SecurityEventType.EMPLOYEE_IMPORT_SIGN_IN_SHEET_ISSUED,
      });
      expect(events).toHaveLength(1);
      expect(JSON.stringify(events[0])).not.toContain(temporaryPassword);

      // First sign-in: no verification, but a password change is required.
      const first = await http()
        .post('/api/auth/login')
        .send({ email, password: temporaryPassword })
        .expect(201);
      expect(first.body.requiresEmailVerification).toBeUndefined();
      expect(first.body.requiresPasswordChange).toBe(true);
      const firstToken = first.body.access_token as string;

      // Everything else is blocked on the server until the password changes.
      for (const [method, path] of [
        ['get', '/api/auth/sessions'],
        ['get', '/api/employees/me'],
        ['get', '/api/employees/import/history'],
      ] as const) {
        const blocked = await http()
          [method](path)
          .set('Authorization', `Bearer ${firstToken}`)
          .expect(401);
        expect(JSON.stringify(blocked.body)).toContain(BLOCKED);
      }
      await http()
        .get('/api/users/me')
        .set('Authorization', `Bearer ${firstToken}`)
        .expect(200);

      // The new password must differ from the temporary one and meet the rule.
      await http()
        .post('/api/users/me/change-password')
        .set('Authorization', `Bearer ${firstToken}`)
        .send({
          old_password: temporaryPassword,
          new_password: temporaryPassword,
        })
        .expect((response) =>
          expect(response.status).toBeGreaterThanOrEqual(400),
        );
      await http()
        .post('/api/users/me/change-password')
        .set('Authorization', `Bearer ${firstToken}`)
        .send({ old_password: temporaryPassword, new_password: 'weakpassword' })
        .expect(400);

      // A second session opened with the temporary password ends on change.
      const otherToken = (
        await http()
          .post('/api/auth/login')
          .send({ email, password: temporaryPassword })
          .expect(201)
      ).body.access_token as string;

      const newPassword = 'Personal#Pass2026';
      const changed = await http()
        .post('/api/users/me/change-password')
        .set('Authorization', `Bearer ${firstToken}`)
        .send({ old_password: temporaryPassword, new_password: newPassword })
        .expect(201);
      const continuedToken = changed.body.accessToken as string;
      expect(continuedToken).toBeTruthy();

      // The returned session continues straight into the app.
      await http()
        .get('/api/auth/sessions')
        .set('Authorization', `Bearer ${continuedToken}`)
        .expect(200);
      await http()
        .get('/api/auth/sessions')
        .set('Authorization', `Bearer ${otherToken}`)
        .expect(401);

      // The temporary password no longer works; the next sign-in goes straight in.
      await http()
        .post('/api/auth/login')
        .send({ email, password: temporaryPassword })
        .expect(401);
      const next = await http()
        .post('/api/auth/login')
        .send({ email, password: newPassword })
        .expect(201);
      expect(next.body.requiresPasswordChange).toBe(false);
      expect(next.body.requiresEmailVerification).toBeUndefined();
      const after = await db
        .getRepository(User)
        .findOneByOrFail({ id: account.user.id });
      expect(after.must_set_password).toBe(false);
      expect(after.is_email_verified).toBe(false);

      // An account in use is never reissued, and re-importing keeps the password.
      const again = await http()
        .get(`/api/employees/import/${batch.batchId}/sign-in-sheet`)
        .set('Authorization', `Bearer ${hrToken}`)
        .expect(200);
      expect(again.body.eligible_count).toBe(0);
      await http()
        .post(`/api/employees/import/${batch.batchId}/sign-in-sheet`)
        .set('Authorization', `Bearer ${hrToken}`)
        .expect(400);
      const reimported = await app
        .get(UsersService)
        .ensureEmployeeImportAccount(companyId, {
          email,
          firstName: 'Neema',
          lastName: 'Imported',
          roleNames: ['EMPLOYEE'],
        });
      expect(reimported.action).toBe('REUSED');
      await http()
        .post('/api/auth/login')
        .send({ email, password: newPassword })
        .expect(201)
        .expect((response) =>
          expect(response.body.requiresPasswordChange).toBe(false),
        );
      expect(sendVerification).not.toHaveBeenCalled();
    });

    it('keeps email verification for accounts the import did not create', async () => {
      const password = 'Registered#Pass2026';
      const user = await db.getRepository(User).save({
        user_no: `FLR${suffix}`.slice(0, 20),
        first_name: 'Registered',
        last_name: 'Employee',
        email: `first-login-registered-${suffix}@example.test`,
        phone: `+256${suffix.slice(-9)}`,
        password: await hashPassword(password),
        status: 'active',
        user_type: 'COMPANY_USER',
        is_email_verified: false,
        must_set_password: true,
      });
      userIds.push(user.id);

      const response = await http()
        .post('/api/auth/login')
        .send({ email: user.email, password })
        .expect(201);
      expect(response.body).toMatchObject({
        requiresEmailVerification: true,
        message: 'Please verify your email address before continuing.',
      });
      expect(response.body.access_token).toBeUndefined();
    });
  },
);
