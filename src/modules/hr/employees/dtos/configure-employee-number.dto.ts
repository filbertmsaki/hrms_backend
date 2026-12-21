import { Matches } from 'class-validator';

export class ConfigureEmployeeNumberDto {
  @Matches(/^[A-Za-z0-9]{2,20}$/, {
    message: 'Enter a prefix of 2–20 letters or digits.',
  })
  prefix: string;
}
