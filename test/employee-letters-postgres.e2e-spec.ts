import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { EmployeeLettersModule1798000100000 } from '../src/database/migrations/1798000100000-EmployeeLettersModule';
import { AddCandidateDocumentEntityType1798000200000 } from '../src/database/migrations/1798000200000-AddCandidateDocumentEntityType';
import { Company } from '../src/modules/companies/entities/company.entity';
import { CompanyUser } from '../src/modules/companies/entities/company-user.entity';
import { User } from '../src/modules/users/entities/user.entity';
import { Employee } from '../src/modules/hr/employees/entities/employee.entity';
import { LetterTemplatesService } from '../src/modules/hr/letters/letter-templates.service';
import { LetterTemplate } from '../src/modules/hr/letters/entities/letter-template.entity';
import { LetterVerificationService } from '../src/modules/hr/letters/letter-verification.service';
import { LetterTypeEnum } from '../src/modules/hr/letters/letter-catalogue';
import { EmployeeLetter } from '../src/modules/hr/letters/entities/employee-letter.entity';
import { EmployeeLetterEvent } from '../src/modules/hr/letters/entities/employee-letter-event.entity';
import { SecurityEvent } from '../src/modules/security/entities/security-event.entity';
import { Document } from '../src/modules/hr/documents/entities/document.entity';
import { HrDocumentsService } from '../src/modules/hr/documents/hr-documents.service';
import { DocumentEntityTypeEnum } from '../src/modules/hr/documents/enums/document-entity-type.enum';
import { FilesService } from '../src/modules/files/files.service';
import { AuthenticatedUser } from '../src/common/interfaces/authenticated-user.interface';
import request from 'supertest';
import type { App } from 'supertest/types';
import { NotificationsService } from '../src/modules/notifications/notifications.service';
import { AppNotification } from '../src/modules/notifications/entities/app-notification.entity';
import { createLetterSmtpSink } from './helpers/letter-smtp-sink';
import { Permission } from '../src/modules/permissions/entities/permission.entity';
import {
  PERMISSION_SEEDS,
  resolvePermissionScope,
} from '../src/modules/permissions/permission-catalog';
import { CompanyUserPermission } from '../src/modules/companies/entities/company-user-permission.entity';
import { hashPassword } from '../src/common/utils/hash.util';
import { execFile, spawnSync } from 'child_process';
import { promisify } from 'util';
import { resolve } from 'path';
import { AddressInfo } from 'net';
import { Server } from 'http';
import { Position } from '../src/modules/hr/positions/entities/position.entity';
import {
  RecruitmentRequest,
  RecruitmentRequestStatus,
} from '../src/modules/hr/recruitment/entities/recruitment-request.entity';
import {
  RecruitmentCandidate,
  RecruitmentCandidateStatus,
} from '../src/modules/hr/recruitment/entities/recruitment-candidate.entity';
import { ProbationLetterService } from '../src/modules/hr/probation/services/probation-letter.service';
import { EmploymentLettersService } from '../src/modules/hr/contracts/employment-letters.service';
import {
  EmploymentLetterTemplate,
  EmploymentLetterType,
} from '../src/modules/hr/contracts/entities/employment-letter-template.entity';
import { ProbationLetterTypeEnum } from '../src/modules/hr/probation/enums/probation-letter-type.enum';
import { ProbationLetterTemplate } from '../src/modules/hr/probation/entities/probation-letter-template.entity';

const databaseReachable =
  process.env.DB_NAME !== 'hrms_e2e' ||
  spawnSync(
    process.execPath,
    [
      '-e',
      `const {Client}=require('pg'); const ssl=['true','1'].includes((process.env.DB_SSL_ENABLED||'').toLowerCase()) ? {rejectUnauthorized:!['false','0'].includes((process.env.DB_SSL_REJECT_UNAUTHORIZED||'').toLowerCase())} : false; const c=new Client({host:process.env.DB_HOST||'localhost',port:Number(process.env.DB_PORT||5432),database:'hrms_e2e',user:process.env.DB_USERNAME||'postgres',password:process.env.DB_PASSWORD||'',ssl,connectionTimeoutMillis:2500}); c.connect().then(()=>c.query('SELECT current_database() AS name')).then(r=>{if(r.rows[0].name!=='hrms_e2e') throw Error('wrong database');return c.end()}).catch(()=>process.exit(1));`,
    ],
    { cwd: process.cwd(), env: process.env, stdio: 'ignore', timeout: 5_000 },
  ).status === 0;
if (!databaseReachable)
  console.warn('Skipping employee letters: hrms_e2e is unreachable.');

(databaseReachable ? describe : describe.skip)(
  'Employee letters lifecycle (PostgreSQL)',
  () => {
    if (process.env.LETTERS_UI_E2E === '1') jest.setTimeout(300_000);
    let app: INestApplication;
    let db: DataSource;
    let companyId: number;
    let smtp: Awaited<ReturnType<typeof createLetterSmtpSink>>;
    const mailEnvKeys = [
      'APP_ENV',
      'MAIL_HOST',
      'MAIL_PORT',
      'MAIL_SECURE',
      'MAIL_USER',
      'MAIL_PASS',
      'MAIL_FROM',
      'MAIL_OVERRIDE_ENABLED',
      'MAIL_TEST_TO',
      'MAIL_TEST_CC',
      'MAIL_TEST_BCC',
      'MAIL_OVERRIDE_ADD_ORIGINAL_RECIPIENTS_TO_BODY',
    ];
    const originalEnv = new Map(
      mailEnvKeys.map((key) => [key, process.env[key]]),
    );
    const userIds: number[] = [];

    beforeAll(async () => {
      if (process.env.DB_NAME !== 'hrms_e2e') {
        throw new Error('This test requires DB_NAME=hrms_e2e');
      }
      smtp = await createLetterSmtpSink();
      process.env.APP_ENV = 'test';
      process.env.MAIL_HOST = '127.0.0.1';
      process.env.MAIL_PORT = String(smtp.port);
      process.env.MAIL_SECURE = 'false';
      process.env.MAIL_USER = 'test';
      process.env.MAIL_PASS = 'test';
      process.env.MAIL_FROM = 'sender@example.test';
      process.env.MAIL_OVERRIDE_ENABLED = 'true';
      process.env.MAIL_TEST_TO = 'sink@example.test';
      process.env.MAIL_TEST_CC = '';
      process.env.MAIL_TEST_BCC = '';
      process.env.MAIL_OVERRIDE_ADD_ORIGINAL_RECIPIENTS_TO_BODY = 'false';
      const { createE2eApp } = jest.requireActual<
        typeof import('./helpers/create-e2e-app')
      >('./helpers/create-e2e-app');
      app = await createE2eApp();
      db = app.get(DataSource);
      const rows = await db.query<Array<{ name: string }>>(
        'SELECT current_database() AS name',
      );
      if (rows[0]?.name !== 'hrms_e2e') throw new Error('Unsafe database');
      const runner = db.createQueryRunner();
      try {
        await new EmployeeLettersModule1798000100000().up(runner);
        await new AddCandidateDocumentEntityType1798000200000().up(runner);
        // A migrated test DB may not have run the base employee permission seeder.
        const grants = PERMISSION_SEEDS.filter(({ name }) =>
          ['employees:read', 'employees:update'].includes(name),
        );
        await db
          .createQueryBuilder()
          .insert()
          .into(Permission)
          .values(
            grants.map(({ name, displayName, description }) => ({
              name,
              display_name: displayName,
              description,
              scope: resolvePermissionScope(name),
              is_system_generated: true,
            })),
          )
          .orIgnore()
          .execute();
      } finally {
        await runner.release();
      }
    });

    afterAll(async () => {
      try {
        if (db?.isInitialized && companyId) {
          const documents = await db
            .getRepository(Document)
            .findBy({ company_id: companyId });
          for (const doc of documents)
            await app.get(FilesService).removeManagedFile(doc.file_path);
          await db.getRepository(RecruitmentCandidate).delete({ companyId });
          await db.getRepository(RecruitmentRequest).delete({ companyId });
          await db.getRepository(ProbationLetterTemplate).delete({ companyId });
          await db
            .getRepository(EmploymentLetterTemplate)
            .delete({ companyId });
          await db.getRepository(Company).delete(companyId);
          if (userIds.length) await db.getRepository(User).delete(userIds);
        }
      } finally {
        await app?.close();
        if (smtp)
          await new Promise<void>((resolve) =>
            smtp.server.close(() => resolve()),
          );
        for (const [key, value] of originalEnv) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    });

    it('snapshots a draft, approves, issues, verifies and cancels it', async () => {
      await request(app.getHttpServer() as App)
        .get('/api/letters')
        .expect(401);
      const suffix = `${Date.now()}-${Math.floor(Math.random() * 100000)}`;
      companyId = (
        await db.getRepository(Company).save({
          name: `Letters ${suffix}`,
          slug: `letters-${suffix}`,
          status: 'active',
        })
      ).id;
      const makeActor = async (name: string): Promise<AuthenticatedUser> => {
        const user = await db.getRepository(User).save({
          user_no: `L${Date.now()}${name.charAt(0)}`.slice(0, 20),
          first_name: 'Test',
          last_name: name,
          email: `letters-${suffix}-${name}@example.test`,
          phone: `+255${String(Date.now()).slice(-8)}${name === 'submitter' ? '1' : name === 'approver' ? '2' : '3'}`,
          password: 'not-a-login-hash',
          status: 'active',
          user_type: 'COMPANY_USER',
          is_email_verified: true,
        });
        userIds.push(user.id);
        const member = await db.getRepository(CompanyUser).save({
          company_id: companyId,
          user_id: user.id,
          status: 'active',
          is_default: true,
        });
        return {
          id: user.id,
          email: user.email,
          scope: 'company',
          userType: 'COMPANY_USER',
          companyId,
          companyMembershipId: member.id,
          roles: [],
          permissions: [
            'data_scope:company',
            'employee_letters:read',
            'employee_letters:create',
            'employee_letters:approve',
            'employee_letters:issue',
            'employee_letters:cancel',
            'letter_templates:manage',
          ],
        };
      };
      const submitter = await makeActor('submitter');
      const approver = await makeActor('approver');
      const restricted = await makeActor('restricted');
      const login = async (actor: AuthenticatedUser, grants: string[]) => {
        for (const name of grants) {
          const permission = await db
            .getRepository(Permission)
            .findOneByOrFail({ name });
          await db.getRepository(CompanyUserPermission).save({
            company_user_id: actor.companyMembershipId,
            permission_id: permission.id,
            scope_type: ['employees:read', 'employees:update'].includes(name)
              ? 'company'
              : null,
          });
        }
        const password = 'LettersTestPass123!';
        await db.getRepository(User).update(actor.id, {
          password: await hashPassword(password),
          auth_token_version: 1,
        });
        const response = await request(app.getHttpServer() as App)
          .post('/api/auth/login')
          .send({ email: actor.email, password })
          .expect(201);
        return response.body.access_token as string;
      };
      const submitterToken = await login(submitter, [
        'data_scope:company',
        'employees:read',
        'employees:update',
        'employee_letters:read',
        'employee_letters:create',
        'employee_letters:approve',
        'letter_templates:manage',
      ]);
      const approverToken = await login(approver, [
        'data_scope:company',
        'employee_letters:read',
        'employee_letters:approve',
        'employee_letters:issue',
        'employee_letters:cancel',
      ]);
      const restrictedToken = await login(restricted, [
        'employee_letters:read',
      ]);
      await request(app.getHttpServer() as App)
        .get('/api/employment-letters/templates')
        .set('Authorization', `Bearer ${restrictedToken}`)
        .expect(403);
      expect(
        await app.get(EmploymentLettersService).listTemplates(submitter),
      ).toEqual([]);
      const notify = jest.spyOn(app.get(NotificationsService), 'createAndPush');
      const employee = await db.getRepository(Employee).save({
        company_id: companyId,
        employee_no: `EMP-${suffix}`.slice(0, 50),
        first_name: 'Asha',
        last_name: 'Mwinyi',
        gender: 'female',
        company_user_id: submitter.companyMembershipId,
      });
      const templates = app.get(LetterTemplatesService);
      await templates.ensureDefaults(companyId);
      await templates.ensureDefaults(companyId);
      expect(
        await db
          .getRepository(LetterTemplate)
          .countBy({ company_id: companyId }),
      ).toBe(15);
      const legacy = await db.getRepository(LetterTemplate).findOneByOrFail({
        company_id: companyId,
        letter_type: LetterTypeEnum.TRANSFER,
      });
      await db
        .getRepository(LetterTemplate)
        .update(legacy.id, { letter_type: 'LEGACY', is_default: false });
      await templates.ensureDefaults(companyId);
      expect(
        await db.getRepository(LetterTemplate).countBy({
          company_id: companyId,
          letter_type: LetterTypeEnum.TRANSFER,
          is_default: true,
        }),
      ).toBe(1);
      const probation = app.get(ProbationLetterService);
      await probation.upsertTemplate(submitter, {
        letter_type: ProbationLetterTypeEnum.CONFIRMATION,
        letterhead: 'People team',
        body: 'Dear {{employee_first_name}}, your employment is confirmed.',
        signatory_name: 'Asha',
        signatory_title: 'HR',
      });
      expect(
        (await probation.listTemplates(submitter)).find(
          (item) => item.letterType === ProbationLetterTypeEnum.CONFIRMATION,
        ),
      ).toMatchObject({
        letterhead: 'People team',
        body: 'Dear {{employee_first_name}}, your employment is confirmed.',
      });
      const template = await templates.create(submitter, {
        letter_type: LetterTypeEnum.CUSTOM,
        name: 'Lifecycle test',
        subject: 'Letter for {{employee_name}}',
        body: 'Dear {{employee_first_name}}, your number is {{employee_number}}.',
        requires_approval: true,
        signatory_name: 'First signatory',
        signatory_title: 'HR Manager',
      });
      const updatedTemplate = await request(app.getHttpServer() as App)
        .patch(`/api/letters/templates/${template.id}`)
        .set('Authorization', `Bearer ${submitterToken}`)
        .send({ signatory_name: 'Updated signatory' })
        .expect(200);
      expect(updatedTemplate.body).toMatchObject({
        current_version: 2,
        signatory_name: 'Updated signatory',
        signatory_title: 'HR Manager',
      });
      expect(updatedTemplate.body.versions).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: expect.any(Number), version: 2 }),
        ]),
      );
      const created = await request(app.getHttpServer() as App)
        .post('/api/letters')
        .set('Authorization', `Bearer ${submitterToken}`)
        .send({
          letter_type: LetterTypeEnum.CUSTOM,
          template_id: template.id,
          employee_id: employee.id,
        })
        .expect(201);
      const draft = created.body as {
        id: number;
        status: string;
        reference_no: string;
      };
      expect(draft.status).toBe('DRAFT');
      expect(draft.reference_no).toMatch(/^LTR-\d{4}-\d{5,}$/);
      await request(app.getHttpServer() as App)
        .get(`/api/letters/${draft.id}`)
        .set('Authorization', `Bearer ${restrictedToken}`)
        .expect(404);
      if (process.env.LETTERS_UI_E2E === '1') {
        await app.listen(0, '127.0.0.1');
        const address = (
          app.getHttpServer() as Server
        ).address() as AddressInfo;
        const frontend = resolve(process.cwd(), '../frontend');
        const actor = {
          ...submitter,
          fullName: 'Test submitter',
          roles: ['HR'],
          permissions: [...submitter.permissions, 'company_dashboard:read'],
          dashboardType: 'admin',
          accessContextResolved: true,
        };
        await promisify(execFile)(
          process.execPath,
          [
            resolve(frontend, 'node_modules/@playwright/test/cli.js'),
            'test',
            'e2e/letters-live.spec.ts',
            '--project=chromium',
            '--reporter=list',
            ...(process.env.LETTERS_UI_OUTPUT_DIR
              ? ['--output', process.env.LETTERS_UI_OUTPUT_DIR]
              : []),
          ],
          {
            cwd: frontend,
            env: {
              ...process.env,
              CI: 'true',
              NODE_ENV: 'development',
              JEST_WORKER_ID: '',
              PLAYWRIGHT_BASE_URL: 'http://127.0.0.1:31937',
              PLAYWRIGHT_SERVER_MODE: 'development',
              PLAYWRIGHT_DEV_BUNDLER: 'turbo',
              NEXT_PUBLIC_API_BASE_URL: '/api',
              INTERNAL_BACKEND_URL: `http://127.0.0.1:${address.port}`,
              LETTERS_TEST_BACKEND: `http://127.0.0.1:${address.port}`,
              LETTERS_TEST_TOKEN: submitterToken,
              LETTERS_TEST_ACTOR: JSON.stringify(actor),
              LETTERS_TEST_REFERENCE: draft.reference_no,
            },
            timeout: 260_000,
            maxBuffer: 2_000_000,
          },
        );
      }
      await request(app.getHttpServer() as App)
        .patch(`/api/letters/${draft.id}`)
        .set('Authorization', `Bearer ${submitterToken}`)
        .send({ body: 'Identification: {{national_id}}' })
        .expect(200);
      const incomplete = await request(app.getHttpServer() as App)
        .post(`/api/letters/${draft.id}/submit`)
        .set('Authorization', `Bearer ${submitterToken}`)
        .send({})
        .expect(400);
      expect(incomplete.body.missing_placeholders).toContain('national_id');
      await request(app.getHttpServer() as App)
        .patch(`/api/letters/${draft.id}`)
        .set('Authorization', `Bearer ${submitterToken}`)
        .send({
          recipient_address: 'Test address',
          body: 'Dear {{employee_first_name}}, your number is {{employee_number}}.',
        })
        .expect(200);
      const submitted = await request(app.getHttpServer() as App)
        .post(`/api/letters/${draft.id}/submit`)
        .set('Authorization', `Bearer ${submitterToken}`)
        .send({})
        .expect(200);
      expect(submitted.body.status).toBe('PENDING_APPROVAL');
      expect(notify).toHaveBeenCalledWith(
        expect.objectContaining({
          receiver_company_user_id: approver.companyMembershipId,
        }),
      );
      expect(
        await db.getRepository(AppNotification).findOneBy({
          company_id: companyId,
          receiver_company_user_id: approver.companyMembershipId,
          entity_type: 'EMPLOYEE_LETTER',
          entity_id: String(draft.id),
        }),
      ).toBeTruthy();
      await db
        .getRepository(Employee)
        .update(employee.id, { first_name: 'Changed' });
      await request(app.getHttpServer() as App)
        .post(`/api/letters/${draft.id}/approve`)
        .set('Authorization', `Bearer ${submitterToken}`)
        .send({})
        .expect(403);
      const approved = await request(app.getHttpServer() as App)
        .post(`/api/letters/${draft.id}/approve`)
        .set('Authorization', `Bearer ${approverToken}`)
        .send({})
        .expect(200);
      expect(approved.body.status).toBe('APPROVED');
      await request(app.getHttpServer() as App)
        .patch(`/api/letters/${draft.id}`)
        .set('Authorization', `Bearer ${submitterToken}`)
        .send({ body: 'changed' })
        .expect(409);
      const issuedResponse = await request(app.getHttpServer() as App)
        .post(`/api/letters/${draft.id}/issue`)
        .set('Authorization', `Bearer ${approverToken}`)
        .send({ send_email: true })
        .expect(200);
      const issued = issuedResponse.body as {
        status: string;
        document_id: number | null;
      };
      expect(issued.status).toBe('ISSUED');
      expect(issuedResponse.body.emailed_at).toEqual(expect.any(String));
      expect(smtp.messages).toHaveLength(1);
      expect(smtp.messages[0]).toContain('sink@example.test');
      expect(smtp.messages[0]).toContain('Content-Type: application/pdf');
      expect(smtp.messages[0]).toContain(`${draft.reference_no}.pdf`);
      expect(
        await db.getRepository(AppNotification).findOneBy({
          company_id: companyId,
          receiver_company_user_id: submitter.companyMembershipId,
          entity_type: 'EMPLOYEE_LETTER',
          entity_id: String(draft.id),
          title: 'Custom letter issued',
        }),
      ).toMatchObject({
        action_url: '/dashboard/me/profile?tab=records&section=documents',
      });
      const stored = await db
        .getRepository(EmployeeLetter)
        .createQueryBuilder('l')
        .addSelect('l.verification_token')
        .where('l.id = :id', { id: draft.id })
        .getOneOrFail();
      expect(stored.values).toMatchObject({
        employee_name: 'Asha Mwinyi',
        employee_first_name: 'Asha',
        employee_number: employee.employee_no,
      });
      expect(issued.document_id).toBeTruthy();
      // Probation uses the same issued PDF but attaches the document to its case.
      await db.getRepository(Document).update(issued.document_id!, {
        entity_type: DocumentEntityTypeEnum.PROBATION_CASE,
        entity_id: 999999,
      });
      const documents = app.get(HrDocumentsService);
      expect(
        await documents.findForEntity(
          companyId,
          DocumentEntityTypeEnum.EMPLOYEE,
          employee.id,
        ),
      ).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: issued.document_id }),
        ]),
      );
      expect(
        (
          await documents.findOneForEntityOrFail(
            companyId,
            DocumentEntityTypeEnum.EMPLOYEE,
            employee.id,
            issued.document_id!,
          )
        ).id,
      ).toBe(issued.document_id);
      await expect(
        documents.findOneForEntityOrFail(
          companyId,
          DocumentEntityTypeEnum.EMPLOYEE,
          employee.id + 100000,
          issued.document_id!,
        ),
      ).rejects.toThrow();
      const selfDocuments = await request(app.getHttpServer() as App)
        .get('/api/me/documents')
        .set('Authorization', `Bearer ${submitterToken}`)
        .expect(200);
      expect(selfDocuments.body).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: issued.document_id,
            is_employee_letter: true,
          }),
        ]),
      );
      await request(app.getHttpServer() as App)
        .get(`/api/me/documents/${issued.document_id}/download`)
        .set('Authorization', `Bearer ${submitterToken}`)
        .expect('Content-Type', /application\/pdf/)
        .expect(200);
      const token = stored.verification_token!;
      const verification = app.get(LetterVerificationService);
      const result = await verification.lookup(token);
      expect(result.status).toBe('valid');
      expect(result).not.toHaveProperty('body');
      const response = await request(app.getHttpServer() as App)
        .post('/api/letters/verification/lookup')
        .send({ token })
        .expect(200);
      expect(response.body).toMatchObject({
        status: 'valid',
        reference_no: draft.reference_no,
        recipient_name: 'Asha Mwinyi',
      });
      expect(response.body).not.toHaveProperty('body');
      const cancelled = await request(app.getHttpServer() as App)
        .post(`/api/letters/${draft.id}/cancel`)
        .set('Authorization', `Bearer ${approverToken}`)
        .send({ reason: 'Issued in error' })
        .expect(200);
      expect(cancelled.body.status).toBe('CANCELLED');
      expect((await verification.lookup(token)).status).toBe('cancelled');
      expect(
        await documents.findForEntity(
          companyId,
          DocumentEntityTypeEnum.EMPLOYEE,
          employee.id,
        ),
      ).not.toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: issued.document_id }),
        ]),
      );
      const events = await db
        .getRepository(EmployeeLetterEvent)
        .findBy({ letter_id: draft.id });
      expect(events.map((event) => event.action)).toEqual(
        expect.arrayContaining([
          'CREATED',
          'UPDATED',
          'SUBMITTED',
          'APPROVED',
          'ISSUED',
          'CANCELLED',
          'VERIFICATION_REVOKED',
        ]),
      );
      const audit = await db.getRepository(SecurityEvent).findBy({
        company_id: companyId,
        resource_type: 'EMPLOYEE_LETTER',
        resource_id: String(draft.id),
      });
      expect(audit.map((event) => event.event_type)).toEqual(
        expect.arrayContaining([
          'EMPLOYEE_LETTER_CREATED',
          'EMPLOYEE_LETTER_SUBMITTED',
          'EMPLOYEE_LETTER_APPROVED',
          'EMPLOYEE_LETTER_ISSUED',
          'EMPLOYEE_LETTER_CANCELLED',
        ]),
      );

      const position = await db
        .getRepository(Position)
        .save({ company_id: companyId, name: 'Accountant' });
      const recruitment = await db.getRepository(RecruitmentRequest).save({
        companyId,
        positionId: position.id,
        managerEmployeeId: employee.id,
        vacancies: 1,
        budgetAmount: '1000',
        jobTitle: 'Accountant',
        jobDescription: 'Accounting',
        status: RecruitmentRequestStatus.APPROVED,
        requestedByCompanyUserId: submitter.companyMembershipId,
      });
      const candidate = await db.getRepository(RecruitmentCandidate).save({
        companyId,
        requestId: recruitment.id,
        firstName: 'Baraka',
        lastName: 'Mushi',
        email: 'baraka@example.test',
        status: RecruitmentCandidateStatus.OFFER_DRAFT,
        offerSalary: '1000',
        offerStartDate: '2026-12-01',
      });
      // Exercise both recipient types and the stored link before issuing a modern offer.
      const legacyApi = request(app.getHttpServer() as App);
      const authorization = `Bearer ${submitterToken}`;
      for (const type of ['OFFER', 'APPOINTMENT']) {
        await legacyApi
          .put('/api/employment-letters/templates')
          .set('Authorization', authorization)
          .send({
            letter_type: type,
            title: 'Archived letter',
            body: '{{employee_name}} / {{employee_number}} / {{hire_date}}',
            signatory_name: 'Test signatory',
            signatory_title: 'HR',
          })
          .expect(200);
      }
      const legacyOffer = await legacyApi
        .post(`/api/employment-letters/candidates/${candidate.id}/offer`)
        .set('Authorization', authorization)
        .expect(201);
      expect(
        (
          await db
            .getRepository(RecruitmentCandidate)
            .findOneByOrFail({ id: candidate.id })
        ).offerDocumentId,
      ).toBe(legacyOffer.body.id);
      const appointment = await legacyApi
        .post(`/api/employment-letters/employees/${employee.id}/appointment`)
        .set('Authorization', authorization)
        .expect(201);
      const legacyDocument = await db
        .getRepository(Document)
        .findOneByOrFail({ id: appointment.body.id });
      // A contract attachment can use the same module and employee as the letter.
      const attachment = await db.getRepository(Document).save({
        company_id: companyId,
        entity_type: legacyDocument.entity_type,
        entity_id: employee.id,
        module: legacyDocument.module,
        document_type: 'EMPLOYMENT_CONTRACT',
        title: 'Contract',
        file_name: 'contract.pdf',
        original_file_name: 'contract.pdf',
        file_path: `test-missing-contract-${suffix}.pdf`,
      });
      const history = await legacyApi
        .get(`/api/employment-letters/employees/${employee.id}/history`)
        .set('Authorization', authorization)
        .expect(200);
      expect(history.body.map((entry: { id: number }) => entry.id)).toEqual([
        appointment.body.id,
      ]);
      const download = await legacyApi
        .get(appointment.body.download_url)
        .set('Authorization', authorization)
        .expect(200);
      expect((download.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
      await legacyApi
        .get(`/api/employment-letters/documents/${attachment.id}/download`)
        .set('Authorization', authorization)
        .expect(404);
      // Rehearse moving the wording of a tenant's appointment template. The
      // old PDF and its link must continue to work through the transfer.
      const sourceTemplate = await db
        .getRepository(EmploymentLetterTemplate)
        .findOneByOrFail({
          companyId,
          letterType: EmploymentLetterType.APPOINTMENT,
        });
      const staged = await legacyApi
        .post('/api/letters/templates')
        .set('Authorization', authorization)
        .send({
          letter_type: 'APPOINTMENT',
          name: sourceTemplate.title,
          subject: sourceTemplate.title,
          body: sourceTemplate.body,
          salutation: '',
          closing: '',
          signatory_name: sourceTemplate.signatoryName,
          signatory_title: sourceTemplate.signatoryTitle,
          is_active: false,
          is_default: false,
          requires_approval: true,
        })
        .expect(201);
      expect(staged.body).toMatchObject({
        current_version: 1,
        is_active: false,
        is_default: false,
        requires_approval: true,
        body: sourceTemplate.body,
      });
      const preserved = await legacyApi
        .get(appointment.body.download_url)
        .set('Authorization', authorization)
        .expect(200);
      expect(preserved.body).toEqual(download.body);
      const offerTemplate = await templates.create(submitter, {
        letter_type: LetterTypeEnum.OFFER,
        name: 'Offer test',
        subject: 'Offer',
        body: 'Dear {{employee_first_name}}, welcome.',
        requires_approval: true,
      });
      const search = await request(app.getHttpServer() as App)
        .get('/api/letters/recipients/search?kind=any&q=Baraka')
        .set('Authorization', `Bearer ${submitterToken}`)
        .expect(200);
      expect(search.body).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ kind: 'candidate', id: candidate.id }),
        ]),
      );
      const offer = await request(app.getHttpServer() as App)
        .post('/api/letters')
        .set('Authorization', `Bearer ${submitterToken}`)
        .send({
          letter_type: 'OFFER',
          template_id: offerTemplate.id,
          candidate_id: candidate.id,
          extra_values: {
            offer_start_date: '2026-12-01',
            offer_salary: '1000',
            offer_expiry_date: '2026-11-30',
          },
        })
        .expect(201);
      const offerId = (offer.body as { id: number }).id;
      await request(app.getHttpServer() as App)
        .post(`/api/letters/${offerId}/submit`)
        .set('Authorization', `Bearer ${submitterToken}`)
        .send({})
        .expect(200);
      await request(app.getHttpServer() as App)
        .post(`/api/letters/${offerId}/approve`)
        .set('Authorization', `Bearer ${approverToken}`)
        .send({})
        .expect(200);
      const issuedOffer = await request(app.getHttpServer() as App)
        .post(`/api/letters/${offerId}/issue`)
        .set('Authorization', `Bearer ${approverToken}`)
        .send({ send_email: false })
        .expect(200);
      expect(
        (
          await db
            .getRepository(RecruitmentCandidate)
            .findOneByOrFail({ id: candidate.id })
        ).offerDocumentId,
      ).toBe(issuedOffer.body.document_id);
    });
  },
);
