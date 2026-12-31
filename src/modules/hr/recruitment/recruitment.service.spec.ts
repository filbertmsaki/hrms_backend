import { RecruitmentService } from './recruitment.service';
import { RecruitmentCandidateStatus } from './entities/recruitment-candidate.entity';
import { RecruitmentRequestStatus } from './entities/recruitment-request.entity';

describe('RecruitmentService', () => {
  const actor = {
    id: 11,
    companyId: 7,
    companyMembershipId: 20,
    employeeId: 18,
    roles: ['HR_OFFICER'],
    permissions: ['recruitment:manage', 'data_scope:company'],
  } as never;

  function harness() {
    const candidate = {
      id: 3,
      companyId: 7,
      requestId: 2,
      firstName: 'Amina',
      lastName: 'Moshi',
      gender: 'female',
      email: 'amina@example.com',
      phone: '+255712345678',
      status: RecruitmentCandidateStatus.SHORTLISTED,
      cvDocumentId: 40,
      checks: { NIDA: { result: 'PASS' } },
      interview: { scores: { 20: { score: 80 } } },
      offerTokenHash: 'hash',
      offerSalary: '1000000',
    };
    const candidates = {
      findOneBy: jest.fn().mockResolvedValue(candidate),
      find: jest.fn().mockResolvedValue([candidate]),
      create: jest.fn((value) => value),
      save: jest.fn(async (value) => value),
    };
    const documents = { purgeForEntity: jest.fn().mockResolvedValue(1) };
    const config = { get: jest.fn().mockReturnValue(30) };
    const lockedQuery = {
      setLock: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      getOne: jest.fn().mockResolvedValue(candidate),
    };
    const transactionalRepository = {
      createQueryBuilder: jest.fn(() => lockedQuery),
      save: jest.fn(async (value) => value),
    };
    const dataSource = {
      transaction: jest.fn(async (work) =>
        work({ getRepository: () => transactionalRepository }),
      ),
    };
    const requests = {
      create: jest.fn((value) => value),
      save: jest.fn(async (value) => value),
    };
    const positions = {
      findOneBy: jest.fn().mockResolvedValue({
        id: 1,
        branch_id: 10,
        department_id: 2,
        headcount: 5,
        name: 'Test role',
      }),
    };
    const employees = {
      findOneBy: jest.fn().mockResolvedValue({ id: 18, company_user_id: 20 }),
    };
    const service = new RecruitmentService(
      dataSource as never,
      config as never,
      {} as never,
      documents as never,
      {} as never,
      {} as never,
      requests as never,
      candidates as never,
      positions as never,
      employees as never,
      {} as never,
    );
    return { service, candidate, candidates, documents, dataSource, requests };
  }

  it('requires the request permission from the linked hiring manager', async () => {
    const { service, requests } = harness();
    const manager = { ...(actor as object), permissions: [] } as never;
    await expect(
      service.createRequest(manager, {
        position_id: 1,
        manager_employee_id: 18,
        vacancies: 1,
        budget_amount: 50,
        job_title: 'Test role',
        job_description: 'Synthetic vacancy',
      } as never),
    ).rejects.toMatchObject({ status: 403 });
    expect(requests.save).not.toHaveBeenCalled();
  });

  it('sets a retention deadline and revokes the offer token when rejected', async () => {
    const { service, candidate, candidates } = harness();
    const result = await service.rejectCandidate(actor, 3);
    expect(result.status).toBe(RecruitmentCandidateStatus.REJECTED);
    expect(candidate.offerTokenHash).toBeNull();
    expect(result.retentionUntil).toBeInstanceOf(Date);
    expect(candidates.save).toHaveBeenCalledTimes(1);
  });

  it('requires the recruitment permission even for a named HR role', async () => {
    const { service, candidates } = harness();
    const withoutPermission = {
      ...(actor as object),
      permissions: ['employees:create'],
    } as never;
    await expect(service.rejectCandidate(withoutPermission, 3)).rejects.toThrow(
      'HR recruitment access required',
    );
    expect(candidates.save).not.toHaveBeenCalled();
  });

  it('allows a custom role with the recruitment permission', async () => {
    const { service } = harness();
    const custom = {
      ...(actor as object),
      roles: ['CUSTOM_HIRING'],
      permissions: ['recruitment:manage', 'data_scope:company'],
    } as never;
    expect((await service.rejectCandidate(custom, 3)).status).toBe(
      RecruitmentCandidateStatus.REJECTED,
    );
  });

  it('refuses to reject a candidate who has already been hired', async () => {
    const { service, candidate, candidates } = harness();
    candidate.status = RecruitmentCandidateStatus.HIRED;
    await expect(service.rejectCandidate(actor, 3)).rejects.toThrow(
      'Accepted candidates cannot be rejected here',
    );
    expect(candidate.status).toBe(RecruitmentCandidateStatus.HIRED);
    expect(candidates.save).not.toHaveBeenCalled();
  });

  it('purges candidate documents and personal data after retention', async () => {
    const { service, candidate, candidates, documents } = harness();
    candidate.status = RecruitmentCandidateStatus.REJECTED;
    const count = await service.purgeExpiredCandidates();
    expect(count).toBe(1);
    expect(documents.purgeForEntity).toHaveBeenCalledWith(7, 'CANDIDATE', 3);
    expect(candidate.email).toBeNull();
    expect(candidate.cvDocumentId).toBeNull();
    expect(candidate.checks).toBeNull();
    expect(candidate.status).toBe(RecruitmentCandidateStatus.PURGED);
    expect(candidates.save).toHaveBeenCalledTimes(1);
  });

  it('accepts an approved offer once inside a transaction', async () => {
    const { service, candidate, dataSource } = harness();
    candidate.status = RecruitmentCandidateStatus.OFFER_APPROVED;
    (candidate as typeof candidate & { offerExpiresAt: Date }).offerExpiresAt =
      new Date(Date.now() + 60000);
    const result = await service.acceptOffer('token');
    expect(dataSource.transaction).toHaveBeenCalledTimes(1);
    expect(result.status).toBe(RecruitmentCandidateStatus.OFFER_ACCEPTED);
    expect(candidate.offerTokenHash).toBeNull();
  });

  it('records a finance rejection with a reason and blocks repeat decisions', async () => {
    const { service, candidate } = harness();
    Object.assign(candidate, {
      status: RecruitmentRequestStatus.PENDING_FINANCE,
      managerApprovedByCompanyUserId: 21,
      hrApprovedByCompanyUserId: 22,
    });
    const finance = {
      ...(actor as object),
      scope: 'company',
      permissions: ['recruitment:finance-review'],
      grants: [
        {
          permissions: ['recruitment:finance-review'],
          scopes: ['company'],
          branchIds: null,
          departmentIds: null,
        },
      ],
      roles: [],
    } as never;
    const result = await service.rejectRequest(
      finance,
      3,
      '  Budget unavailable  ',
    );
    expect(result.status).toBe(RecruitmentRequestStatus.REJECTED);
    expect(result.rejectionReason).toBe('Budget unavailable');
    expect(result.rejectedByCompanyUserId).toBe(20);
    expect(result.rejectedAt).toBeInstanceOf(Date);
    await expect(service.rejectRequest(finance, 3, 'Again')).rejects.toThrow(
      'Request has no pending approval',
    );
  });

  it('rejects an unauthorized or blank rejection without changing the request', async () => {
    const { service, candidate } = harness();
    Object.assign(candidate, {
      status: RecruitmentRequestStatus.PENDING_FINANCE,
      managerApprovedByCompanyUserId: 21,
      hrApprovedByCompanyUserId: 22,
    });
    await expect(service.rejectRequest(actor, 3, 'No budget')).rejects.toThrow(
      'Finance approval required',
    );
    await expect(service.rejectRequest(actor, 3, '   ')).rejects.toThrow(
      'rejection reason',
    );
    expect(candidate.status).toBe(RecruitmentRequestStatus.PENDING_FINANCE);
  });
});
