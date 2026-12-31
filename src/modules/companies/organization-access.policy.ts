import { SetMetadata } from '@nestjs/common';

export enum OrganizationRole {
  ADMIN = 'ORGANIZATION_ADMIN',
  CENTRAL_HR = 'CENTRAL_HR',
}

export type OrganizationAction =
  | 'discover'
  | 'directory'
  | 'management'
  | 'central-hr'
  | 'workforce-reporting';

export const ORGANIZATION_ACTION = Symbol('organization-action');

export const AuthorizeOrganizationAction = (action: OrganizationAction) =>
  SetMetadata(ORGANIZATION_ACTION, action);
