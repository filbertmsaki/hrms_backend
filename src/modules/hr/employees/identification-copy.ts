const DIRECTORY = ['documents', 'employee-identifications'];

export const IDENTIFICATION_COPY_PATH_PREFIX = `/private-uploads/${DIRECTORY.join('/')}/`;

export function identificationCopyDirectory(
  companyId: number,
  employeeId: number,
) {
  return [...DIRECTORY, `company-${companyId}`, `employee-${employeeId}`];
}

export function isIdentificationCopyPath(
  path: string | null | undefined,
  companyId: number,
  employeeId: number,
): path is string {
  const prefix = `/private-uploads/${identificationCopyDirectory(companyId, employeeId).join('/')}/`;
  return (
    !!path?.startsWith(prefix) &&
    /^id-copy-[0-9a-f-]{36}\.pdf$/i.test(path.slice(prefix.length))
  );
}
