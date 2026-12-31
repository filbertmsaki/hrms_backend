import { Injectable, Logger } from '@nestjs/common';
import { SmsSettingsService } from './sms-settings.service';
import axios from 'axios';
import { XMLParser } from 'fast-xml-parser';
import Decimal from 'decimal.js';
import { normalizeTanzaniaPhone } from '../../common/utils/tanzania-phone.util';
import { APP_NAME } from '../../config/app-brand';

export type SmsSendResult = {
  reference: string;
  providerCode: string | null;
  providerMessage: string | null;
  rawResponse: string;
  segmentCount: number;
  estimatedCost?: { amount: string; currency: string };
};

@Injectable()
export class SmsService {
  private readonly logger = new Logger(SmsService.name);
  private readonly parser = new XMLParser({
    ignoreAttributes: false,
    trimValues: true,
  });

  constructor(private readonly settings: SmsSettingsService) {}

  async sendGenericNotificationSms(
    phone: string,
    title: string,
    message: string,
    actionUrl: string | null | undefined,
    companyId: number | null,
  ): Promise<SmsSendResult> {
    const smsMessage = this.composeMessage(title, message, actionUrl);
    return this.sendTextSms(phone, smsMessage, companyId);
  }

  async sendTextSms(
    phone: string,
    smsMessage: string,
    companyId: number | null,
  ): Promise<SmsSendResult> {
    const {
      url,
      password,
      username,
      shortcode,
      channel,
      timeoutMs,
      testRecipient,
      allowInternational,
      tariff,
    } = await this.settings.deliveryGateway(companyId);
    const reference = String(Date.now());
    const international = phone.trim().replace(/[\s()-]/g, '');
    const normalizedPhone =
      normalizeTanzaniaPhone(phone) ??
      (allowInternational &&
      /^\+[1-9]\d{6,14}$/.test(international) &&
      !international.startsWith('+255')
        ? international
        : null);
    if (!normalizedPhone) {
      throw Object.assign(
        new Error(
          'Phone number must be valid and permitted by the SMS gateway policy',
        ),
        { code: 'INVALID_RECIPIENT' },
      );
    }
    const gatewayMsisdn = (testRecipient ?? normalizedPhone).slice(1);
    const content = testRecipient
      ? `[TEST] ${APP_NAME} SMS routing test`
      : smsMessage;
    const segmentCount = smsSegmentCount(content);
    if (segmentCount > 6) {
      throw Object.assign(new Error('SMS exceeds six message segments'), {
        code: 'PROVIDER_REJECTED',
      });
    }

    const response = await axios.get<string>(url, {
      params: {
        message: content,
        msisdn: gatewayMsisdn,
        channel,
        shortcode,
        reference,
        username,
        password,
      },
      timeout: timeoutMs,
      maxRedirects: 0,
      responseType: 'text',
      transformResponse: [(data: string) => data],
    });

    const rawResponse =
      typeof response.data === 'string'
        ? response.data.trim()
        : String(response.data ?? '').trim();

    if (!rawResponse) {
      throw new Error('SMS gateway returned an empty response');
    }

    const redact = (text: string) =>
      [
        password,
        encodeURIComponent(password),
        username,
        encodeURIComponent(username),
      ]
        .filter(Boolean)
        .reduce(
          (content, secret) => content.split(secret).join('[redacted]'),
          text,
        );
    const parsed = this.parseGatewayResponse(rawResponse);
    const providerCode = parsed.error_code ?? null;
    const message = parsed.message ?? parsed.error_desc ?? parsed.description;
    const providerMessage = message ? redact(message) : null;
    const safeResponse = redact(rawResponse);

    if (providerCode !== '200') {
      throw Object.assign(
        new Error(
          providerMessage
            ? `SMS gateway rejected the request (${providerCode ?? 'unknown'}): ${providerMessage}`
            : `SMS gateway rejected the request (${providerCode ?? 'unknown'})`,
        ),
        { code: providerCode ? 'PROVIDER_REJECTED' : 'SUBMISSION_UNKNOWN' },
      );
    }

    this.logger.log(
      `SMS gateway accepted reference ${reference} (${segmentCount} segment(s)).`,
    );

    return {
      reference,
      providerCode,
      providerMessage,
      rawResponse: safeResponse,
      segmentCount,
      ...(tariff && {
        estimatedCost: {
          amount: new Decimal(tariff.per_segment).mul(segmentCount).toFixed(6),
          currency: tariff.currency,
        },
      }),
    };
  }

  private composeMessage(
    title: string,
    message: string,
    actionUrl?: string | null,
  ): string {
    return [title.trim(), message.trim(), actionUrl?.trim() ?? '']
      .filter((part) => part.length > 0)
      .join('\n');
  }

  private parseGatewayResponse(rawResponse: string): Record<string, string> {
    const sanitized = rawResponse.replace(/<br\s*\/?>/gi, ' ');
    const parsed = this.parser.parse(sanitized) as unknown;
    const flattened = this.flattenFirstObject(parsed);

    return Object.fromEntries(
      Object.entries(flattened).map(([key, value]) => [key, String(value)]),
    );
  }

  private flattenFirstObject(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== 'object') {
      return {};
    }

    if (Array.isArray(value)) {
      const [first] = value as unknown[];
      return this.flattenFirstObject(first);
    }

    const record = value as Record<string, unknown>;
    const keys = Object.keys(record);
    const isFlat = keys.every((key) => {
      const item = record[key];
      return (
        item === null || ['string', 'number', 'boolean'].includes(typeof item)
      );
    });

    if (isFlat) {
      return record;
    }

    for (const key of keys) {
      const nested = this.flattenFirstObject(record[key]);
      if (Object.keys(nested).length > 0) {
        return nested;
      }
    }

    return {};
  }
}

export function smsSegmentCount(message: string): number {
  const basic = new Set(
    '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡' +
      'ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà',
  );
  const extended = new Set('\f^{}\\[~]|€');
  let septets = 0;
  for (const value of message) {
    if (basic.has(value)) {
      septets++;
    } else if (extended.has(value)) {
      septets += 2;
    } else {
      return message.length <= 70 ? 1 : Math.ceil(message.length / 67);
    }
  }
  return septets <= 160 ? 1 : Math.ceil(septets / 153);
}
