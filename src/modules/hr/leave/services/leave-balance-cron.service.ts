import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { CompanyOperationsService } from '../../shared/company-operations.service';
import { LeaveBalanceService } from './leave-balance.service';

@Injectable()
export class LeaveBalanceCronService implements OnModuleInit {
  private readonly logger = new Logger(LeaveBalanceCronService.name);

  constructor(
    private readonly operations: CompanyOperationsService,
    private readonly leaveBalanceService: LeaveBalanceService,
    private readonly configService: ConfigService,
  ) {}

  async onModuleInit(): Promise<void> {
    const appEnv = this.configService.get<string>('APP_ENV');
    const nodeEnv = this.configService.get<string>('NODE_ENV');

    if (appEnv === 'test' || nodeEnv === 'test') {
      this.logger.log(
        'Skipping startup leave balance generation in test environment',
      );
      return;
    }

    await this.generateCurrentYearBalancesForAllCompanies('startup');
  }

  @Cron('*/15 * * * *', { waitForCompletion: true })
  async generateCurrentYearBalances(): Promise<void> {
    await this.generateCurrentYearBalancesForAllCompanies('daily-cron');
  }

  private async generateCurrentYearBalancesForAllCompanies(
    trigger: 'startup' | 'daily-cron',
  ): Promise<void> {
    await this.operations.runDaily(
      'leave-balances',
      trigger === 'startup' ? '00:00' : '01:00',
      async ({ companyId, date }) => {
        const fiscalYear = this.leaveBalanceService.getFiscalYearFromDate(date);
        const result =
          await this.leaveBalanceService.generateBalancesForCompany(
            companyId,
            fiscalYear,
            {
              forceRecalculate: true,
              asOfDate: date,
            },
          );
        this.logger.log(
          `Generated ${result.generated_balances} leave balances for company ${companyId} in fiscal year ${fiscalYear} via ${trigger}`,
        );
      },
    );
  }
}
