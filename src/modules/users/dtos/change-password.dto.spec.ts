import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { ChangePasswordDto } from './change-password.dto';
import { generateTemporaryPassword } from '../email-verification-exemption';

describe('ChangePasswordDto', () => {
  const errorsFor = async (newPassword: string) =>
    (
      await validate(
        plainToInstance(ChangePasswordDto, {
          old_password: 'Tmp#Pass9word',
          new_password: newPassword,
        }),
      )
    ).filter((error) => error.property === 'new_password');

  it.each(['password', 'Password1', 'password#1', 'PASSWORD#1', 'Sh#1rt'])(
    'rejects %s, which breaks the password rule',
    async (password) => {
      expect(await errorsFor(password)).not.toHaveLength(0);
    },
  );

  it('accepts a password that meets the rule', async () => {
    expect(await errorsFor('Personal#Pass2026')).toHaveLength(0);
  });

  it('accepts every generated temporary password, and they are unique', async () => {
    const passwords = Array.from({ length: 200 }, () =>
      generateTemporaryPassword(),
    );
    expect(new Set(passwords).size).toBe(passwords.length);
    for (const password of passwords.slice(0, 50)) {
      expect(password).toHaveLength(12);
      expect(await errorsFor(password)).toHaveLength(0);
    }
  });
});
