import { containsPattern } from './like-pattern.util';

describe('containsPattern', () => {
  it('wraps the trimmed term in wildcards', () => {
    expect(containsPattern('  Main door ')).toBe('%Main door%');
  });

  it('matches the user’s wildcard characters literally', () => {
    expect(containsPattern('50%_off\\')).toBe('%50\\%\\_off\\\\%');
  });
});
