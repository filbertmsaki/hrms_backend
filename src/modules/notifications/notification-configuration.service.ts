import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Brackets, IsNull, Repository } from 'typeorm';
import { NotificationRuleQueryDto } from './dto/notification-rule-query.dto';
import { NotificationTemplateQueryDto } from './dto/notification-template-query.dto';
import {
  UpdateNotificationRuleDto,
  UpsertNotificationRuleDto,
} from './dto/upsert-notification-rule.dto';
import {
  UpdateNotificationTemplateDto,
  UpsertNotificationTemplateDto,
} from './dto/upsert-notification-template.dto';
import { NotificationRule } from './entities/notification-rule.entity';
import { NotificationTemplate } from './entities/notification-template.entity';
import { NotificationChannelEnum } from './enums/notification-channel.enum';
import { NotificationPriorityEnum } from './enums/notification-priority.enum';
import { NotificationTemplateStatusEnum } from './enums/notification-template-status.enum';

type TemplateVariables = Record<string, unknown>;

@Injectable()
export class NotificationConfigurationService {
  constructor(
    @InjectRepository(NotificationTemplate)
    private readonly templateRepository: Repository<NotificationTemplate>,
    @InjectRepository(NotificationRule)
    private readonly ruleRepository: Repository<NotificationRule>,
  ) {}

  async listTemplates(companyId: number, query: NotificationTemplateQueryDto) {
    const qb = this.templateRepository.createQueryBuilder('template').where(
      new Brackets((where) => {
        where
          .where('template.companyId = :companyId', { companyId })
          .orWhere('template.companyId IS NULL');
      }),
    );

    qb.andWhere(
      `(template.companyId IS NOT NULL OR NOT EXISTS (
      SELECT 1 FROM notification_templates local WHERE local.company_id = :companyId AND local.template_code = template.template_code
    ))`,
      { companyId },
    );
    if (query.status) {
      qb.andWhere('template.status = :status', { status: query.status });
    }

    if (query.template_code?.trim()) {
      qb.andWhere('template.templateCode = :templateCode', {
        templateCode: query.template_code.trim(),
      });
    }

    if (query.search?.trim()) {
      qb.andWhere(
        `(
          LOWER(template.templateCode) LIKE :search OR
          LOWER(template.title) LIKE :search OR
          LOWER(template.systemMessage) LIKE :search
        )`,
        { search: `%${query.search.trim().toLowerCase()}%` },
      );
    }

    return qb
      .orderBy('template.companyId', 'DESC', 'NULLS LAST')
      .addOrderBy('template.templateCode', 'ASC')
      .getMany();
  }

  async getTemplate(companyId: number, id: number) {
    const template = await this.templateRepository.findOne({
      where: [
        { id, companyId },
        { id, companyId: IsNull() },
      ],
    });

    if (!template) {
      throw new NotFoundException('Notification template not found.');
    }

    return template;
  }

  async createTemplate(companyId: number, dto: UpsertNotificationTemplateDto) {
    const template = this.templateRepository.create({
      companyId,
      templateCode: dto.template_code.trim(),
      title: dto.title.trim(),
      emailSubject: this.trimOptional(dto.email_subject),
      systemMessage: dto.system_message.trim(),
      emailBody: this.trimOptional(dto.email_body),
      mobileMessage: this.trimOptional(dto.mobile_message),
      availableVariables: this.normalizeVariables(dto.available_variables),
      status: dto.status ?? NotificationTemplateStatusEnum.ACTIVE,
    });

    this.validateTemplateVariables(template);
    return this.templateRepository.save(template);
  }

  async updateTemplate(
    companyId: number,
    id: number,
    dto: UpdateNotificationTemplateDto,
  ) {
    const template = await this.getTemplate(companyId, id);

    const patch = this.templatePatch(dto);
    if (template.companyId === null) {
      return this.templateRepository.manager.transaction(async (manager) => {
        await manager.query('SELECT pg_advisory_xact_lock($1, $2)', [
          companyId,
          template.id,
        ]);
        const repo = manager.getRepository(NotificationTemplate);
        const existing = await repo.findOneBy({
          companyId,
          templateCode: template.templateCode,
        });
        const local =
          existing ??
          repo.create({
            ...template,
            id: undefined,
            companyId,
            createdAt: undefined,
            updatedAt: undefined,
          });
        const changed = Object.assign(local, patch);
        this.validateTemplateVariables(changed);
        return repo.save(changed);
      });
    }
    const changed = Object.assign(template, patch);
    this.validateTemplateVariables(changed);
    return this.templateRepository.save(changed);
  }

  async templateVersions(companyId: number, id: number) {
    const template = await this.getTemplate(companyId, id);
    return this.templateRepository.query<
      { version: number; created_at: Date }[]
    >(
      `SELECT version, created_at FROM notification_template_versions
       WHERE template_id = $1 ORDER BY version DESC LIMIT 100`,
      [template.id],
    );
  }

  async previewTemplate(companyId: number, id: number) {
    const template = await this.getTemplate(companyId, id);
    const samples = Object.fromEntries(
      (template.availableVariables ?? []).map((variable) => [
        variable,
        '[' + variable + ']',
      ]),
    );
    return this.renderTemplateContent(template, samples);
  }

  async duplicateTemplate(companyId: number, id: number, code: string) {
    if (!/^[a-z0-9][a-z0-9_.-]{0,119}$/i.test(code)) {
      throw new BadRequestException('Enter a valid template code');
    }
    const template = await this.getTemplate(companyId, id);
    return this.createTemplate(companyId, {
      template_code: code,
      title: template.title,
      system_message: template.systemMessage,
      email_body: template.emailBody,
      email_subject: template.emailSubject,
      mobile_message: template.mobileMessage,
      available_variables: template.availableVariables,
      status: NotificationTemplateStatusEnum.INACTIVE,
    });
  }

  async restoreTemplate(companyId: number, id: number, version: number) {
    const template = await this.getTemplate(companyId, id);
    const [copy] = await this.templateRepository.query<
      {
        snapshot: UpdateNotificationTemplateDto;
      }[]
    >(
      'SELECT snapshot FROM notification_template_versions WHERE template_id = $1 AND version = $2',
      [template.id, version],
    );
    if (!copy) throw new NotFoundException('Template version was not found');
    return this.updateTemplate(companyId, id, copy.snapshot);
  }

  async resolveTemplate(
    companyId: number,
    templateCode: string,
  ): Promise<NotificationTemplate | null> {
    const code = templateCode.trim();
    if (!code) {
      return null;
    }

    const preferred = await this.templateRepository
      .createQueryBuilder('template')
      .where('template.templateCode = :code', { code })
      .andWhere(
        new Brackets((where) => {
          where
            .where('template.companyId = :companyId', { companyId })
            .orWhere('template.companyId IS NULL');
        }),
      )
      .orderBy('template.companyId', 'DESC', 'NULLS LAST')
      .getOne();
    return preferred?.status === NotificationTemplateStatusEnum.ACTIVE
      ? preferred
      : null;
  }

  async renderTemplate(
    companyId: number,
    templateCode: string,
    variables: TemplateVariables,
  ) {
    const template = await this.resolveTemplate(companyId, templateCode);
    if (!template) {
      return null;
    }

    return this.renderTemplateContent(template, variables);
  }

  private renderTemplateContent(
    template: NotificationTemplate,
    variables: TemplateVariables,
  ) {
    return {
      template,
      title: this.renderText(template.title, variables),
      systemMessage: this.renderText(template.systemMessage, variables),
      emailSubject: template.emailSubject
        ? this.renderText(template.emailSubject, variables)
        : null,
      emailBody: template.emailBody
        ? this.renderText(template.emailBody, variables)
        : null,
      mobileMessage: template.mobileMessage
        ? this.renderText(template.mobileMessage, variables)
        : null,
    };
  }

  private validateTemplateVariables(template: NotificationTemplate): void {
    if (!template.title || !template.systemMessage) {
      throw new BadRequestException('A title and in-app message are required');
    }
    const allowed = new Set(template.availableVariables ?? []);
    const content = [
      template.title,
      template.systemMessage,
      template.emailSubject,
      template.emailBody,
      template.mobileMessage,
    ].filter((value): value is string => !!value);
    for (const text of content) {
      for (const match of text.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g)) {
        const key = match[1].trim();
        if (!/^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$/.test(key) || !allowed.has(key)) {
          throw new BadRequestException(
            'Template contains an undeclared or invalid placeholder',
          );
        }
      }
    }
  }

  async listRules(companyId: number, query: NotificationRuleQueryDto) {
    const qb = this.ruleRepository.createQueryBuilder('rule').where(
      new Brackets((where) => {
        where
          .where('rule.companyId = :companyId', { companyId })
          .orWhere('rule.companyId IS NULL');
      }),
    );

    qb.andWhere(
      `(rule.companyId IS NOT NULL OR NOT EXISTS (
      SELECT 1 FROM notification_rules local WHERE local.company_id = :companyId AND local.notification_type = rule.notification_type
        AND local.trigger_event = rule.trigger_event AND local.recipient_type = rule.recipient_type
    ))`,
      { companyId },
    );
    if (query.notification_type?.trim()) {
      qb.andWhere('rule.notificationType = :notificationType', {
        notificationType: query.notification_type.trim(),
      });
    }

    if (query.trigger_event?.trim()) {
      qb.andWhere('rule.triggerEvent = :triggerEvent', {
        triggerEvent: query.trigger_event.trim(),
      });
    }

    if (query.related_module?.trim()) {
      qb.andWhere('rule.relatedModule = :relatedModule', {
        relatedModule: query.related_module.trim(),
      });
    }

    if (typeof query.enabled === 'boolean') {
      qb.andWhere('rule.enabled = :enabled', { enabled: query.enabled });
    }

    if (query.search?.trim()) {
      qb.andWhere(
        `(
          LOWER(rule.notificationType) LIKE :search OR
          LOWER(rule.triggerEvent) LIKE :search OR
          LOWER(rule.recipientType) LIKE :search OR
          LOWER(COALESCE(rule.relatedModule, '')) LIKE :search
        )`,
        { search: `%${query.search.trim().toLowerCase()}%` },
      );
    }

    return qb
      .orderBy('rule.companyId', 'DESC', 'NULLS LAST')
      .addOrderBy('rule.relatedModule', 'ASC')
      .addOrderBy('rule.notificationType', 'ASC')
      .getMany();
  }

  async resolveRule(
    companyId: number,
    triggerEvent: string,
    notificationType: string,
    recipientType?: string,
  ): Promise<NotificationRule | null> {
    const event = triggerEvent.trim();
    if (!event) {
      return null;
    }

    const rules = await this.ruleRepository
      .createQueryBuilder('rule')
      .where('rule.triggerEvent = :event', { event })
      .andWhere(
        new Brackets((where) => {
          where
            .where('rule.companyId = :companyId', { companyId })
            .orWhere('rule.companyId IS NULL');
        }),
      )
      .andWhere('rule.notificationType IN (:...types)', {
        types: [...new Set([notificationType, 'GENERAL'])],
      })
      .getMany();
    const recipient = recipientType?.trim().toUpperCase();
    for (const scope of [companyId, null]) {
      for (const type of new Set([notificationType, 'GENERAL'])) {
        const candidates = rules.filter(
          (rule) => rule.companyId === scope && rule.notificationType === type,
        );
        const match =
          candidates.find(
            (rule) => rule.recipientType.trim().toUpperCase() === recipient,
          ) ??
          candidates.find(
            (rule) => rule.recipientType.trim().toUpperCase() === 'ANY',
          );
        if (match) return match;
        if (!recipient && candidates.length === 1) return candidates[0];
      }
    }
    return null;
  }

  async getRule(companyId: number, id: number) {
    const rule = await this.ruleRepository.findOne({
      where: [
        { id, companyId },
        { id, companyId: IsNull() },
      ],
    });

    if (!rule) {
      throw new NotFoundException('Notification rule not found.');
    }

    return rule;
  }

  async createRule(companyId: number, dto: UpsertNotificationRuleDto) {
    const rule = this.ruleRepository.create({
      companyId,
      notificationType: dto.notification_type.trim(),
      triggerEvent: dto.trigger_event.trim(),
      templateCode: this.trimOptional(dto.template_code),
      relatedModule: this.trimOptional(dto.related_module),
      reminderBeforeMinutes: dto.reminder_before_minutes ?? null,
      reminderAfterMinutes: dto.reminder_after_minutes ?? null,
      escalationAfterMinutes: dto.escalation_after_minutes ?? null,
      repeatIntervalMinutes: dto.repeat_interval_minutes ?? null,
      recipientType: dto.recipient_type.trim(),
      channels: this.normalizeChannels(dto.channels),
      priority: dto.priority ?? NotificationPriorityEnum.MEDIUM,
      enabled: dto.enabled ?? true,
      metadata: dto.metadata ?? null,
    });

    return this.ruleRepository.save(rule);
  }

  async updateRule(
    companyId: number,
    id: number,
    dto: UpdateNotificationRuleDto,
  ) {
    const rule = await this.getRule(companyId, id);

    const patch = this.rulePatch(dto);
    if (rule.companyId === null) {
      return this.ruleRepository.manager.transaction(async (manager) => {
        await manager.query('SELECT pg_advisory_xact_lock($1, $2)', [
          companyId,
          rule.id,
        ]);
        const repo = manager.getRepository(NotificationRule);
        const existing = await repo.findOneBy({
          companyId,
          notificationType: rule.notificationType,
          triggerEvent: rule.triggerEvent,
          recipientType: rule.recipientType,
        });
        const local =
          existing ??
          repo.create({
            ...rule,
            id: undefined,
            companyId,
            createdAt: undefined,
            updatedAt: undefined,
          });
        return repo.save(Object.assign(local, patch));
      });
    }
    return this.ruleRepository.save(Object.assign(rule, patch));
  }

  private templatePatch(dto: UpdateNotificationTemplateDto) {
    return {
      ...(dto.title !== undefined ? { title: dto.title.trim() } : {}),
      ...(dto.email_subject !== undefined
        ? { emailSubject: this.trimOptional(dto.email_subject) }
        : {}),
      ...(dto.system_message !== undefined
        ? { systemMessage: dto.system_message.trim() }
        : {}),
      ...(dto.email_body !== undefined
        ? { emailBody: this.trimOptional(dto.email_body) }
        : {}),
      ...(dto.mobile_message !== undefined
        ? { mobileMessage: this.trimOptional(dto.mobile_message) }
        : {}),
      ...(dto.available_variables !== undefined
        ? {
            availableVariables: this.normalizeVariables(
              dto.available_variables,
            ),
          }
        : {}),
      ...(dto.status !== undefined ? { status: dto.status } : {}),
    };
  }

  private rulePatch(dto: UpdateNotificationRuleDto) {
    return {
      ...(dto.trigger_event !== undefined
        ? { triggerEvent: dto.trigger_event.trim() }
        : {}),
      ...(dto.template_code !== undefined
        ? { templateCode: this.trimOptional(dto.template_code) }
        : {}),
      ...(dto.related_module !== undefined
        ? { relatedModule: this.trimOptional(dto.related_module) }
        : {}),
      ...(dto.reminder_before_minutes !== undefined
        ? { reminderBeforeMinutes: dto.reminder_before_minutes }
        : {}),
      ...(dto.reminder_after_minutes !== undefined
        ? { reminderAfterMinutes: dto.reminder_after_minutes }
        : {}),
      ...(dto.escalation_after_minutes !== undefined
        ? { escalationAfterMinutes: dto.escalation_after_minutes }
        : {}),
      ...(dto.repeat_interval_minutes !== undefined
        ? { repeatIntervalMinutes: dto.repeat_interval_minutes }
        : {}),
      ...(dto.recipient_type !== undefined
        ? { recipientType: dto.recipient_type.trim() }
        : {}),
      ...(dto.channels !== undefined
        ? { channels: this.normalizeChannels(dto.channels) }
        : {}),
      ...(dto.priority !== undefined ? { priority: dto.priority } : {}),
      ...(dto.enabled !== undefined ? { enabled: dto.enabled } : {}),
      ...(dto.metadata !== undefined ? { metadata: dto.metadata } : {}),
    };
  }

  private normalizeChannels(channels: NotificationChannelEnum[]) {
    return Array.from(new Set(channels));
  }

  private normalizeVariables(variables: string[] | undefined) {
    return Array.from(
      new Set(
        (variables ?? []).map((variable) => variable.trim()).filter(Boolean),
      ),
    );
  }

  private renderText(template: string, variables: TemplateVariables): string {
    return template.replace(
      /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g,
      (_match: string, key: string) => {
        const value: unknown = variables[key];
        return this.renderValue(value);
      },
    );
  }

  private renderValue(value: unknown): string {
    if (value === null || value === undefined) {
      return '';
    }

    if (typeof value === 'string') {
      return value;
    }

    if (
      typeof value === 'number' ||
      typeof value === 'boolean' ||
      typeof value === 'bigint'
    ) {
      return value.toString();
    }

    if (value instanceof Date) {
      return value.toISOString();
    }

    try {
      return JSON.stringify(value);
    } catch {
      return '';
    }
  }

  private trimOptional(value: string | null | undefined): string | null {
    const trimmed = value?.trim();
    return trimmed ? trimmed : null;
  }
}
