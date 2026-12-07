import { BadRequestException } from '@nestjs/common';
import { TANZANIA_OR_UGANDA_PHONE_CANONICAL_REGEX } from '../../../common/utils/tanzania-phone.util';
import {
  CONTACT_DESIGNATIONS,
  ContactDesignation,
  FamilyContactPolicyDto,
} from './dtos/family-contact.dto';
import { EmployeeRelative } from './entities/employee-relative.entity';

export const FAMILY_DOCUMENT_TYPE = 'family_contact_support';
export const LEGACY_ARCHIVED_RELATIVE = '[ARCHIVED_RELATIVE]';
export const DEFAULT_FAMILY_CONTACT_POLICY: Required<FamilyContactPolicyDto> = {
  minimum_relatives: 0,
  minimum_next_of_kin: 1,
  minimum_emergency_contacts: 1,
  allow_multiple_next_of_kin: true,
  allow_multiple_emergency_contacts: true,
  require_primary_next_of_kin: true,
  allow_non_relative_emergency_contacts: true,
  allow_multiple_designations: true,
  allow_self_service: true,
  require_hr_approval: true,
  include_in_profile_completion: true,
  maintain_change_history: true,
  allow_address: true,
  address_required_for: [],
  national_id_required_for: [],
  documents_required_for: [],
};
export type FamilyContactPolicy = typeof DEFAULT_FAMILY_CONTACT_POLICY;

export function resolveFamilyContactPolicy(
  metadata: Record<string, unknown> | null,
): FamilyContactPolicy {
  const stored = metadata?.family_contacts as
    | FamilyContactPolicyDto
    | undefined;
  const policy = { ...DEFAULT_FAMILY_CONTACT_POLICY };
  for (const key of Object.keys(policy) as Array<keyof FamilyContactPolicy>) {
    const value = stored?.[key];
    if (
      value !== null &&
      value !== undefined &&
      typeof value === typeof policy[key]
    ) {
      Object.assign(policy, { [key]: value });
    }
  }
  return policy;
}

export function validateFamilyContactPolicy(policy: FamilyContactPolicy) {
  if (!policy.allow_multiple_next_of_kin && policy.minimum_next_of_kin > 1) {
    throw new BadRequestException(
      'The minimum next of kin exceeds the allowed maximum.',
    );
  }
  if (
    !policy.allow_multiple_emergency_contacts &&
    policy.minimum_emergency_contacts > 1
  ) {
    throw new BadRequestException(
      'The minimum emergency contacts exceeds the allowed maximum.',
    );
  }
  if (
    !policy.allow_non_relative_emergency_contacts &&
    !policy.allow_multiple_designations
  ) {
    throw new BadRequestException(
      'Allow multiple designations or allow non-relative emergency contacts.',
    );
  }
  if (!policy.allow_address && policy.address_required_for.length) {
    throw new BadRequestException(
      'Enable address collection before making addresses required.',
    );
  }
}

export function isActiveFamilyContact(row: EmployeeRelative) {
  return (
    !row.archived_at && !row.relationship?.startsWith(LEGACY_ARCHIVED_RELATIVE)
  );
}

export function contactDesignations(
  row: EmployeeRelative,
): ContactDesignation[] {
  return CONTACT_DESIGNATIONS.filter(
    (role) =>
      ({
        relative: row.is_relative,
        next_of_kin: row.is_next_of_kin,
        emergency_contact: row.is_emergency_contact,
      })[role],
  );
}

export function contactFieldIssues(
  row: EmployeeRelative,
  policy: FamilyContactPolicy,
): string[] {
  const roles = contactDesignations(row);
  const requires = (selected: ContactDesignation[]) =>
    roles.some((role) => selected.includes(role));
  const issues: string[] = [];
  if (!row.full_name?.trim()) issues.push('Enter the contact’s full name.');
  if (!row.relationship?.trim()) issues.push('Enter the relationship.');
  if (!roles.length) issues.push('Select at least one contact designation.');
  if (!policy.allow_multiple_designations && roles.length > 1)
    issues.push('Company policy allows one designation per contact.');
  if (
    row.is_emergency_contact &&
    !row.is_relative &&
    !policy.allow_non_relative_emergency_contacts
  )
    issues.push('Emergency contacts must also be designated as relatives.');
  if (
    (row.is_next_of_kin || row.is_emergency_contact) &&
    !TANZANIA_OR_UGANDA_PHONE_CANONICAL_REGEX.test(row.phone ?? '')
  )
    issues.push(
      'A valid primary phone is required for next of kin and emergency contacts.',
    );
  if (
    row.is_emergency_contact &&
    (!row.emergency_priority || row.emergency_priority < 1)
  )
    issues.push('Enter a positive emergency contact priority.');
  if (requires(policy.address_required_for) && !row.address?.trim())
    issues.push(
      'A residential address is required for the selected designation.',
    );
  if (requires(policy.national_id_required_for) && !row.national_id_ciphertext)
    issues.push('A national ID is required for the selected designation.');
  if (requires(policy.documents_required_for) && !row.supporting_document_id)
    issues.push(
      'A supporting document is required for the selected designation.',
    );
  return issues;
}

export function familyContactRequirements(
  rows: EmployeeRelative[],
  policy: FamilyContactPolicy,
) {
  const active = rows.filter(isActiveFamilyContact);
  const valid = active.filter(
    (row) => !row.review_required && !contactFieldIssues(row, policy).length,
  );
  const counts = {
    relatives: valid.filter((row) => row.is_relative).length,
    next_of_kin: valid.filter((row) => row.is_next_of_kin).length,
    emergency_contacts: valid.filter((row) => row.is_emergency_contact).length,
  };
  const missing: Record<string, { label: string; count: number }> = {};
  if (counts.relatives < policy.minimum_relatives)
    missing.relatives = {
      label: 'relatives',
      count: policy.minimum_relatives - counts.relatives,
    };
  if (counts.next_of_kin < policy.minimum_next_of_kin)
    missing.next_of_kin = {
      label: 'next of kin',
      count: policy.minimum_next_of_kin - counts.next_of_kin,
    };
  if (counts.emergency_contacts < policy.minimum_emergency_contacts)
    missing.emergency_contacts = {
      label: 'emergency contacts',
      count: policy.minimum_emergency_contacts - counts.emergency_contacts,
    };
  if (
    !policy.allow_multiple_next_of_kin &&
    active.filter((row) => row.is_next_of_kin).length > 1
  )
    missing.next_of_kin_limit = {
      label: 'next-of-kin limit to review',
      count: 1,
    };
  if (
    !policy.allow_multiple_emergency_contacts &&
    active.filter((row) => row.is_emergency_contact).length > 1
  )
    missing.emergency_contact_limit = {
      label: 'emergency-contact limit to review',
      count: 1,
    };
  if (
    policy.require_primary_next_of_kin &&
    (counts.next_of_kin > 0 || policy.minimum_next_of_kin > 0) &&
    !valid.some((row) => row.is_primary_next_of_kin)
  ) {
    missing.primary_next_of_kin = { label: 'primary next of kin', count: 1 };
  }
  return {
    counts,
    missing,
    complete: !Object.keys(missing).length,
    review_count: active.filter((row) => row.review_required).length,
  };
}

const identityText = (value: string | undefined) =>
  (value ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();

export function sameFamilyContact(
  left: EmployeeRelative,
  right: EmployeeRelative,
) {
  if (identityText(left.full_name) !== identityText(right.full_name))
    return false;
  const samePhone =
    left.phone &&
    right.phone &&
    left.phone.replace(/\D/g, '') === right.phone.replace(/\D/g, '');
  const sameEmail =
    left.email &&
    right.email &&
    identityText(left.email) === identityText(right.email);
  const sameRelationship =
    identityText(left.relationship) === identityText(right.relationship);
  return Boolean(
    samePhone ||
    sameEmail ||
    (sameRelationship &&
      !left.phone &&
      !right.phone &&
      !left.email &&
      !right.email),
  );
}
