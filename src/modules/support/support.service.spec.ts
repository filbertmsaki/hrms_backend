import { ServiceUnavailableException } from '@nestjs/common';
import { SupportService } from './support.service';

describe('support escalation recipients', () => {
  const actor = { email: 'employee@example.com' } as never;
  it('sends only to configured recipients and removes duplicates', async () => {
    const mail = {
      sendSupportEscalationEmail: jest.fn().mockResolvedValue({}),
    };
    const config = {
      get: jest
        .fn()
        .mockReturnValue('help@example.com, it@example.com, help@example.com'),
    };
    const result = await new SupportService(
      mail as never,
      config as never,
    ).escalate(actor, { summary: 'Need help' });
    expect(mail.sendSupportEscalationEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: ['help@example.com', 'it@example.com'],
        summary: 'Need help',
      }),
    );
    expect(result.message).toContain('configured IT support team');
  });
  it.each(['', 'help@example.com, bad address'])(
    'fails closed for missing or invalid recipients',
    async (value) => {
      const mail = { sendSupportEscalationEmail: jest.fn() };
      const config = { get: jest.fn().mockReturnValue(value) };
      await expect(
        new SupportService(mail as never, config as never).escalate(actor, {
          summary: 'Need help',
        }),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(mail.sendSupportEscalationEmail).not.toHaveBeenCalled();
    },
  );
});
