/**
 * The product name, in one place. To rebrand, change the two words here and in
 * the frontend's src/lib/brand.ts.
 *
 * Not brand names, so leave them alone: company names, and the JWT issuer and
 * audience ("alliance-hrms"), which would sign everyone out if they changed.
 */
export const APP_BRAND = { primary: 'Umoja', secondary: 'HRMS' } as const;

export const APP_NAME = `${APP_BRAND.primary} ${APP_BRAND.secondary}`;

/** For HTML emails: the first word extra bold, the second in normal weight. */
export const APP_NAME_HTML = `<span style="font-weight:800;">${APP_BRAND.primary}</span> <span style="font-weight:400;">${APP_BRAND.secondary}</span>`;
