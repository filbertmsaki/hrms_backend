function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export function companyIssuer(name: string, metadata: unknown) {
  const meta = record(metadata);
  const legal = record(meta.legal);
  const registration = text(legal.registration_number);
  const tin = text(legal.tin);
  return {
    name,
    legalName: text(legal.legal_name) ?? text(meta.legal_name) ?? name,
    address:
      text(legal.address) ?? text(meta.address) ?? text(meta.company_address),
    phone: text(legal.phone) ?? text(meta.phone) ?? text(meta.company_phone),
    email: text(legal.email) ?? text(meta.email) ?? text(meta.company_email),
    website: text(meta.website),
    logoUrl:
      text(meta.logo_url) ?? text(record(meta.contract_branding).logo_data_url),
    timezone: text(meta.timezone),
    identifiers:
      [registration && `Registration No. ${registration}`, tin && `TIN ${tin}`]
        .filter(Boolean)
        .join(' · ') || null,
  };
}

export function embeddedDocumentLogo(value: string): Buffer | null {
  if (value.length > 420_000) return null;
  const payload =
    /^data:image\/(?:png|jpeg);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value)?.[1];
  if (!payload) return null;
  const bytes = Buffer.from(payload, 'base64');
  const png = bytes
    .subarray(0, 8)
    .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const jpeg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  return png || jpeg ? bytes : null;
}

export function publicCompanySignInBrand(name: string, metadata: unknown) {
  const meta = record(metadata);
  const settings = record(meta.sign_in_branding);
  if (settings.enabled !== true) return null;
  const issuer = companyIssuer(name, meta);
  const logo =
    text(settings.logo_url) ??
    issuer.logoUrl ??
    text(record(meta.contract_branding).logo_data_url);
  const publicUpload =
    logo &&
    /^\/uploads\/(?:[\w-]+\/)*[\w.-]+\.(?:png|jpe?g|webp)$/i.test(logo) &&
    !logo.includes('..');
  const embeddedLogo =
    logo &&
    logo.length <= 420_000 &&
    /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(logo);
  const supportEmail = text(settings.support_email);
  return {
    name: issuer.name,
    legalName: issuer.legalName,
    logoUrl: publicUpload || embeddedLogo ? logo : null,
    supportEmail:
      supportEmail && /^[\w.+-]+@[\w.-]+\.[a-z]{2,}$/i.test(supportEmail)
        ? supportEmail
        : null,
  };
}
