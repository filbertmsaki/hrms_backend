// These queries must also run against the schema before the numbering migration.
export const employeeNumberCandidates = `
  SELECT e.company_id, e.id AS employee_id, e.employee_no AS previous_number,
    substring(btrim(e.employee_no) FROM '[0-9]+$')::numeric AS ordinal,
    upper(btrim(s.prefix)) AS prefix
  FROM employees e LEFT JOIN employee_number_sequences s ON s.company_id=e.company_id
  WHERE btrim(e.employee_no) ~ '^([A-Za-z0-9]{2,20}[-/])?[0-9]+$'
`;

export const employeeNumberIssues = `
  WITH candidates AS (${employeeNumberCandidates}),
  prefixes AS (
    SELECT company_id,upper(btrim(prefix)) AS prefix FROM employee_number_sequences
  )
  SELECT e.company_id,e.id AS employee_id,e.employee_no AS value,'MISSING_NUMBER' AS issue
    FROM employees e WHERE NULLIF(btrim(e.employee_no),'') IS NULL
  UNION ALL
  SELECT e.company_id,e.id,e.employee_no,'INVALID_NUMBER'
    FROM employees e WHERE NULLIF(btrim(e.employee_no),'') IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM candidates c WHERE c.employee_id=e.id)
  UNION ALL
  SELECT c.company_id,c.employee_id,c.previous_number,'ORDINAL_OUT_OF_RANGE'
    FROM candidates c WHERE ordinal<1 OR ordinal>=9223372036854775807::numeric
  UNION ALL
  SELECT e.company_id,e.id,e.employee_no,'COMPANY_PREFIX_REQUIRED'
    FROM employees e LEFT JOIN prefixes p ON p.company_id=e.company_id
    WHERE NULLIF(p.prefix,'') IS NULL
  UNION ALL
  SELECT p.company_id,NULL,p.prefix,'INVALID_COMPANY_PREFIX' FROM prefixes p
    WHERE p.prefix<>'' AND p.prefix !~ '^[A-Z0-9]{2,20}$'
  UNION ALL
  SELECT p.company_id,NULL,p.prefix,'DUPLICATE_COMPANY_PREFIX' FROM prefixes p
    WHERE p.prefix<>'' AND EXISTS (SELECT 1 FROM prefixes other
      WHERE other.prefix=p.prefix AND other.company_id<>p.company_id)
  UNION ALL
  SELECT c.company_id,c.employee_id,c.previous_number,'DUPLICATE_COMPANY_ORDINAL' FROM candidates c
    JOIN (SELECT company_id,ordinal FROM candidates GROUP BY company_id,ordinal HAVING count(*)>1) duplicate
      USING(company_id,ordinal)
`;
