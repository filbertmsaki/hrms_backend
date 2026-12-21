export const FAMILY_CONTACT_PERMISSIONS = {
  read: 'employee_family_contacts:read',
  create: 'employee_family_contacts:create',
  update: 'employee_family_contacts:update',
  remove: 'employee_family_contacts:remove',
  kin: 'employee_family_contacts:manage-next-of-kin',
  emergency: 'employee_family_contacts:manage-emergency-contacts',
  history: 'employee_family_contacts:view-history',
  policy: 'employee_family_contacts:manage-policy',
  exception: 'employee_family_contacts:grant-exception',
} as const;

export const FAMILY_CONTACT_PERMISSION_DEFINITIONS = [
  {
    name: FAMILY_CONTACT_PERMISSIONS.read,
    displayName: 'View family contacts',
    description: 'View family contacts within the assigned employee scope.',
  },
  {
    name: FAMILY_CONTACT_PERMISSIONS.create,
    displayName: 'Create family contacts',
    description: 'Create employee family contact records.',
  },
  {
    name: FAMILY_CONTACT_PERMISSIONS.update,
    displayName: 'Update family contacts',
    description: 'Edit employee family contact records.',
  },
  {
    name: FAMILY_CONTACT_PERMISSIONS.remove,
    displayName: 'Deactivate family contacts',
    description: 'Deactivate employee family contact records.',
  },
  {
    name: FAMILY_CONTACT_PERMISSIONS.kin,
    displayName: 'Manage next of kin',
    description: 'Change next-of-kin designations and the primary next of kin.',
  },
  {
    name: FAMILY_CONTACT_PERMISSIONS.emergency,
    displayName: 'Manage emergency contacts',
    description: 'Change emergency contact designations and priorities.',
  },
  {
    name: FAMILY_CONTACT_PERMISSIONS.history,
    displayName: 'View family contact history',
    description:
      'Read contact changes for employees within the assigned scope.',
  },
  {
    name: FAMILY_CONTACT_PERMISSIONS.policy,
    displayName: 'Manage family contact requirements',
    description: 'Configure the active company’s family contact requirements.',
  },
  {
    name: FAMILY_CONTACT_PERMISSIONS.exception,
    displayName: 'Grant family contact exceptions',
    description:
      'Authorize an auditable, time-limited exception to minimum contact requirements.',
  },
];

const {
  read,
  create,
  update,
  remove,
  kin,
  emergency,
  history,
  policy,
  exception,
} = FAMILY_CONTACT_PERMISSIONS;
export const FAMILY_CONTACT_ROLE_GRANTS: Record<string, string[]> = {
  COMPANY_ADMIN: [
    read,
    create,
    update,
    remove,
    kin,
    emergency,
    history,
    policy,
    exception,
  ],
  HR_ADMIN: [
    read,
    create,
    update,
    remove,
    kin,
    emergency,
    history,
    policy,
    exception,
  ],
  HR_MANAGER: [
    read,
    create,
    update,
    remove,
    kin,
    emergency,
    history,
    policy,
    exception,
  ],
  HR_OFFICER: [read, create, update, remove, kin, emergency, history],
};
