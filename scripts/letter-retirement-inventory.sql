-- Run on the deployment being reviewed. Only aggregate counts leave the DB.
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;

SELECT letter_type, (contract_type IS NOT NULL) AS contract_specific,
       count(*) AS templates, count(DISTINCT company_id) AS companies,
       count(*) FILTER (WHERE version > 1) AS revised_templates,
       count(*) FILTER (WHERE length(title) > 160) AS titles_exceeding_new_name_limit
FROM employment_letter_templates
GROUP BY letter_type, (contract_type IS NOT NULL)
ORDER BY 1, 2;

WITH historical AS (
  SELECT id, company_id, document_type, entity_type, file_path
  FROM documents
  WHERE module = 'CONTRACT'
    AND document_type IN ('OFFER_LETTER', 'APPOINTMENT_LETTER', 'JOINING_FORM_LETTER', 'OTHER_LETTER')
)
SELECT document_type, entity_type, count(*) AS documents,
       count(*) FILTER (WHERE nullif(trim(file_path), '') IS NULL) AS missing_stored_path,
       count(*) FILTER (WHERE EXISTS (
         SELECT 1 FROM recruitment_candidates c
         WHERE c.company_id = h.company_id AND c.offer_document_id = h.id
       )) AS referenced_by_candidate,
       count(*) FILTER (WHERE EXISTS (
         SELECT 1 FROM employee_letters l
         WHERE l.company_id = h.company_id AND l.document_id = h.id
       )) AS referenced_by_lifecycle_letter
FROM historical h
GROUP BY document_type, entity_type
ORDER BY 1, 2;

SELECT count(*) AS candidate_offer_links,
       count(*) FILTER (WHERE d.id IS NULL) AS missing_or_cross_company_document
FROM recruitment_candidates c
LEFT JOIN documents d ON d.id = c.offer_document_id AND d.company_id = c.company_id
WHERE c.offer_document_id IS NOT NULL;

SELECT letter_type, count(*) AS lifecycle_templates,
       count(*) FILTER (WHERE is_default AND is_active AND deleted_at IS NULL) AS active_defaults
FROM letter_templates GROUP BY letter_type ORDER BY 1;

COMMIT;
