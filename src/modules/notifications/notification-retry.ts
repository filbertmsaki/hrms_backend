import { NotificationDeliveryStatusEnum } from './enums/notification-delivery-status.enum';

const MAX_DELIVERY_ATTEMPTS = 5;

export function nextDeliveryAttempt(attempt: number, now = Date.now()): Date {
  const delay = Math.min(60_000 * 2 ** Math.max(0, attempt - 1), 3_600_000);
  return new Date(now + delay + Math.floor(Math.random() * delay * 0.2));
}

export function classifyDeliveryFailure(error: unknown, attempt: number) {
  const detail = error as {
    code?: string;
    responseCode?: number;
    response?: { status?: number };
  } | null;
  const smtp = detail?.responseCode;
  const http = detail?.response?.status;
  const code = detail?.code ?? '';
  const transient =
    (smtp !== undefined && smtp >= 400 && smtp < 500) ||
    http === 429 ||
    ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN'].includes(code);
  if (transient) {
    return {
      status:
        attempt < MAX_DELIVERY_ATTEMPTS
          ? NotificationDeliveryStatusEnum.RETRYING
          : NotificationDeliveryStatusEnum.PERMANENT_FAILURE,
      reason:
        attempt < MAX_DELIVERY_ATTEMPTS
          ? 'Provider temporarily unavailable'
          : 'Provider retry limit reached',
    };
  }
  if (
    (smtp !== undefined && smtp >= 500) ||
    (http !== undefined && http >= 400 && http < 500) ||
    ['EAUTH', 'EENVELOPE', 'INVALID_RECIPIENT', 'PROVIDER_REJECTED'].includes(
      code,
    )
  ) {
    return {
      status: NotificationDeliveryStatusEnum.PERMANENT_FAILURE,
      reason: 'Provider rejected the configured request',
    };
  }
  return {
    status: NotificationDeliveryStatusEnum.UNKNOWN,
    reason: 'Provider submission could not be confirmed',
  };
}
