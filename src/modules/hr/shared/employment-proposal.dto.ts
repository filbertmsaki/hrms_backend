import { IsEnum, IsOptional } from 'class-validator';
import { EmploymentContractType } from '../contracts/entities/employment-contract.entity';
import {
  EmployeeCategory,
  WorkingArrangement,
} from './employment-classification';

export class EmploymentProposalDto {
  @IsOptional()
  @IsEnum(EmployeeCategory)
  employee_category?: EmployeeCategory;

  @IsOptional()
  @IsEnum(WorkingArrangement)
  working_arrangement?: WorkingArrangement;

  @IsOptional()
  @IsEnum(EmploymentContractType)
  proposed_contract_type?: EmploymentContractType;
}
