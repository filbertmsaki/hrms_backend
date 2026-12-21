import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { SortDirection } from '../../../../../common/dto/pagination.dto';
import { buildPaginationMeta } from '../../../shared/hr.utils';
import { Branch } from '../../../branches/entities/branch.entity';
import { Timetable } from './entities/timetable.entity';
import { CreateTimetableDto } from './dtos/create-timetable.dto';
import { UpdateTimetableDto } from './dtos/update-timetable.dto';
import { TimetableQueryDto } from './dtos/timetable-query.dto';
import { TimetableDay } from '../timetable-days/entities/timetable-day.entity';
import { TimetableDayShiftOption } from '../timetable-days/entities/timetable-day-shift-option.entity';
import { TimetableHolidayRule } from '../timetable-holiday-rules/entities/timetable-holiday-rule.entity';
import { TimetableRotation } from '../timetable-rotations/entities/timetable-rotation.entity';
import { TimetableRotationRule } from '../timetable-rotation-rules/entities/timetable-rotation-rule.entity';
import { WorkforceConfigurationVersionsService } from '../../processing/workforce-configuration-versions.service';
import {
  ensureCompanyOwnedEntity,
  ensureUniqueEntity,
  normalizeNullableText,
  normalizeTrimmedText,
} from '../../shared/attendance-domain.utils';

@Injectable()
export class TimetablesService {
  constructor(
    @InjectRepository(Timetable)
    private readonly timetableRepository: Repository<Timetable>,
    @InjectRepository(Branch)
    private readonly branchRepository: Repository<Branch>,
    private readonly configurationVersions: WorkforceConfigurationVersionsService,
  ) {}

  private async ensureBranch(
    companyId: number,
    branchId?: number | null,
  ): Promise<void> {
    if (!branchId) return;
    await ensureCompanyOwnedEntity(
      this.branchRepository,
      { id: branchId, company_id: companyId },
      'branch_id does not belong to the active company',
    );
  }

  private async findOrFail(companyId: number, id: number): Promise<Timetable> {
    const item = await this.timetableRepository.findOne({
      where: { id, companyId },
    });
    if (!item) throw new NotFoundException('Timetable not found');
    return item;
  }

  private async setDefaultTimetable(
    companyId: number,
    timetableId: number,
    isDefault: boolean,
  ): Promise<void> {
    if (!isDefault) {
      return;
    }

    await this.timetableRepository.manager.transaction(async (manager) => {
      await manager
        .getRepository(Timetable)
        .update({ companyId, isDefault: true }, { isDefault: false });

      const result = await manager
        .getRepository(Timetable)
        .update({ id: timetableId, companyId }, { isDefault: true });

      if (!result.affected) {
        throw new NotFoundException('Timetable not found');
      }
    });
  }

  async create(
    companyId: number,
    createdBy: number | null,
    dto: CreateTimetableDto,
  ) {
    await this.ensureBranch(companyId, dto.branch_id);

    const code = normalizeTrimmedText(dto.code);
    const name = normalizeTrimmedText(dto.name);

    await ensureUniqueEntity(
      this.timetableRepository,
      { companyId, code },
      'Timetable code already exists for this company',
    );
    await ensureUniqueEntity(
      this.timetableRepository,
      { companyId, name },
      'Timetable name already exists for this company',
    );

    const created = await this.timetableRepository.save(
      this.timetableRepository.create({
        companyId,
        branchId: dto.branch_id ?? null,
        name,
        code,
        description: normalizeNullableText(dto.description) ?? null,
        timetableType: dto.timetable_type,
        timezone: normalizeTrimmedText(dto.timezone),
        isDefault: dto.is_default ?? false,
        lateAfterMinutes: dto.late_after_minutes ?? null,
        halfDayAfterMinutes: dto.half_day_after_minutes ?? null,
        absentAfterMinutes: dto.absent_after_minutes ?? null,
        allowEarlyCheckin: dto.allow_early_checkin ?? null,
        allowLateCheckout: dto.allow_late_checkout ?? null,
        autoAbsentIfNoCheckin: dto.auto_absent_if_no_checkin ?? null,
        maxOvertimeMinutes: dto.max_overtime_minutes ?? null,
        status: dto.status,
        createdBy,
      }),
    );

    await this.setDefaultTimetable(companyId, created.id, created.isDefault);
    return created;
  }

  async findAll(companyId: number, query: TimetableQueryDto) {
    const {
      page = 1,
      limit = 20,
      sortBy = 'created_at',
      sortOrder = SortDirection.DESC,
      search,
      branch_id,
      timetable_type,
      status,
    } = query;

    const qb = this.timetableRepository
      .createQueryBuilder('timetable')
      .where('timetable.company_id = :companyId', { companyId });

    if (branch_id)
      qb.andWhere('timetable.branch_id = :branchId', { branchId: branch_id });
    if (timetable_type)
      qb.andWhere('timetable.timetable_type = :timetableType', {
        timetableType: timetable_type,
      });
    if (status) qb.andWhere('timetable.status = :status', { status });
    if (search?.trim())
      qb.andWhere('(timetable.name LIKE :term OR timetable.code LIKE :term)', {
        term: `%${search.trim()}%`,
      });

    const sortFieldMap: Record<string, string> = {
      name: 'name',
      code: 'code',
      created_at: 'createdAt',
      updated_at: 'updatedAt',
    };
    const safeSortBy = sortFieldMap[sortBy] ?? sortFieldMap.created_at;
    const direction = sortOrder === SortDirection.ASC ? 'ASC' : 'DESC';

    const [items, total] = await qb
      .orderBy(`timetable.${safeSortBy}`, direction)
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();

    return {
      data: items,
      meta: buildPaginationMeta(total, items.length, limit, page),
    };
  }

  async findOne(companyId: number, id: number) {
    return this.findOrFail(companyId, id);
  }

  async duplicate(
    companyId: number,
    id: number,
    createdBy: number | null,
    name: string,
    code: string,
  ) {
    return this.timetableRepository.manager.transaction(async (manager) => {
      const timetables = manager.getRepository(Timetable);
      const source = await timetables.findOne({ where: { id, companyId } });
      if (!source) throw new NotFoundException('Timetable not found');
      const nextName = normalizeTrimmedText(name);
      const nextCode = normalizeTrimmedText(code);
      await ensureUniqueEntity(
        timetables,
        { companyId, name: nextName },
        'Timetable name already exists for this company',
      );
      await ensureUniqueEntity(
        timetables,
        { companyId, code: nextCode },
        'Timetable code already exists for this company',
      );
      const timetable = await timetables.save(
        timetables.create({
          ...source,
          id: undefined,
          name: nextName,
          code: nextCode,
          isDefault: false,
          createdBy,
          createdAt: undefined,
          updatedAt: undefined,
        }),
      );
      const days = manager.getRepository(TimetableDay);
      const options = manager.getRepository(TimetableDayShiftOption);
      for (const day of await days.findBy({ timetableId: id })) {
        const newDay = await days.save(
          days.create({
            ...day,
            id: undefined,
            timetableId: timetable.id,
            createdAt: undefined,
          }),
        );
        const sourceOptions = await options.findBy({ timetableDayId: day.id });
        await options.save(
          sourceOptions.map((option) =>
            options.create({
              ...option,
              id: undefined,
              timetableDayId: newDay.id,
              createdAt: undefined,
              updatedAt: undefined,
            }),
          ),
        );
      }
      const holidays = manager.getRepository(TimetableHolidayRule);
      await holidays.save(
        (await holidays.findBy({ timetableId: id })).map((rule) =>
          holidays.create({
            ...rule,
            id: undefined,
            timetableId: timetable.id,
            createdAt: undefined,
          }),
        ),
      );
      const rotations = manager.getRepository(TimetableRotation);
      const rules = manager.getRepository(TimetableRotationRule);
      for (const rotation of await rotations.findBy({ timetableId: id })) {
        const newRotation = await rotations.save(
          rotations.create({
            ...rotation,
            id: undefined,
            timetableId: timetable.id,
            createdAt: undefined,
          }),
        );
        await rules.save(
          (await rules.findBy({ rotationId: rotation.id })).map((rule) =>
            rules.create({
              ...rule,
              id: undefined,
              rotationId: newRotation.id,
              createdAt: undefined,
            }),
          ),
        );
      }
      return timetable;
    });
  }

  async update(
    companyId: number,
    id: number,
    dto: UpdateTimetableDto,
    actorId: number,
  ) {
    const item = await this.findOrFail(companyId, id);
    const before = { ...item };

    if (dto.branch_id !== undefined) {
      await this.ensureBranch(companyId, dto.branch_id);
      item.branchId = dto.branch_id ?? null;
    }

    if (dto.name !== undefined) {
      const name = normalizeTrimmedText(dto.name);
      await ensureUniqueEntity(
        this.timetableRepository,
        { companyId, name },
        'Timetable name already exists for this company',
        item.id,
      );
      item.name = name;
    }

    if (dto.code !== undefined) {
      const code = normalizeTrimmedText(dto.code);
      await ensureUniqueEntity(
        this.timetableRepository,
        { companyId, code },
        'Timetable code already exists for this company',
        item.id,
      );
      item.code = code;
    }

    if (dto.description !== undefined)
      item.description = normalizeNullableText(dto.description) ?? null;
    if (dto.timetable_type !== undefined)
      item.timetableType = dto.timetable_type;
    if (dto.timezone !== undefined)
      item.timezone = normalizeTrimmedText(dto.timezone);
    if (dto.is_default !== undefined) item.isDefault = dto.is_default;
    if (dto.late_after_minutes !== undefined)
      item.lateAfterMinutes = dto.late_after_minutes;
    if (dto.half_day_after_minutes !== undefined)
      item.halfDayAfterMinutes = dto.half_day_after_minutes;
    if (dto.absent_after_minutes !== undefined)
      item.absentAfterMinutes = dto.absent_after_minutes;
    if (dto.allow_early_checkin !== undefined)
      item.allowEarlyCheckin = dto.allow_early_checkin;
    if (dto.allow_late_checkout !== undefined)
      item.allowLateCheckout = dto.allow_late_checkout;
    if (dto.auto_absent_if_no_checkin !== undefined)
      item.autoAbsentIfNoCheckin = dto.auto_absent_if_no_checkin;
    if (dto.max_overtime_minutes !== undefined)
      item.maxOvertimeMinutes = dto.max_overtime_minutes;
    if (dto.status !== undefined) item.status = dto.status;

    if (dto.effective_on) {
      const scheduled = await this.configurationVersions.scheduleEdit({
        companyId,
        actorId,
        kind: 'WORK_SCHEDULE',
        repository: this.timetableRepository,
        before,
        after: item,
        effectiveOn: dto.effective_on,
      });
      if (scheduled) return { ...before, scheduled_change: scheduled };
    }

    const saved = await this.timetableRepository.save(item);
    await this.setDefaultTimetable(companyId, saved.id, saved.isDefault);
    return this.findOrFail(companyId, saved.id);
  }

  async remove(companyId: number, id: number): Promise<{ message: string }> {
    const item = await this.findOrFail(companyId, id);
    await this.timetableRepository.softRemove(item);
    await this.configurationVersions.cancelAllScheduled(
      companyId,
      'WORK_SCHEDULE',
      id,
    );
    return { message: 'Timetable deleted successfully' };
  }
}
