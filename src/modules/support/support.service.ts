import {
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { isEmail } from 'class-validator';
import { AuthenticatedUser } from '../../common/interfaces/authenticated-user.interface';
import { MailService } from '../mail/mail.service';

@Injectable()
export class SupportService {
  constructor(
    private readonly mailService: MailService,
    private readonly config: ConfigService,
  ) {}

  async escalate(
    actor: AuthenticatedUser,
    body: {
      summary?: string;
      transcript?: Array<{ role?: string; content?: string }>;
    },
  ) {
    const summary = body.summary?.trim() ?? '';
    const transcript = (body.transcript ?? [])
      .map((entry) => {
        const content = entry.content?.trim() ?? '';
        if (!content) return '';
        const who = entry.role === 'assistant' ? 'Assistant' : 'User';
        return `${who}: ${content}`;
      })
      .filter(Boolean)
      .join('\n');

    if (!summary && !transcript) {
      throw new BadRequestException('Add a short note or chat first.');
    }

    const recipients = [
      ...new Set(
        (this.config.get<string>('SUPPORT_ESCALATION_RECIPIENTS') ?? '')
          .split(',')
          .map((value) => value.trim())
          .filter(Boolean),
      ),
    ];
    if (!recipients.length || recipients.some((email) => !isEmail(email))) {
      throw new ServiceUnavailableException(
        'Support escalation is not configured. Contact your administrator.',
      );
    }

    const ticketId = `IT-${Date.now().toString(36).toUpperCase()}`;
    const requesterName = [actor.email].filter(Boolean).join(' ');

    await this.mailService.sendSupportEscalationEmail({
      to: recipients,
      ticketId,
      summary,
      transcript,
      requesterEmail: actor.email,
      requesterName,
    });

    return {
      ticketId,
      message: 'Your request was sent to the configured IT support team.',
    };
  }
}
