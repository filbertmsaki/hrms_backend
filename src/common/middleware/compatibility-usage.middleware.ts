import type { RequestHandler } from 'express';

// Emit only fixed interface labels. IDs, verification tokens, query strings,
// headers and payloads must never be copied into these events.
const interfaces: [RegExp, string][] = [
  [
    /^\/employment-letters\/documents\/[^/]+\/download\/?$/i,
    'legacy-letter-download',
  ],
  [/^\/employment-letters(?:\/|$)/i, 'legacy-letters'],
  [/^\/letters(?:\/|$)/i, 'letters'],
  [/^\/attendance\/devices(?:\/|$)/i, 'legacy-devices'],
  [/^\/access-control\/attendance-devices(?:\/|$)/i, 'devices'],
  [/^\/me\/field-follow-ups(?:\/|$)/i, 'legacy-follow-ups'],
  [/^\/me\/field-visits\/follow-ups(?:\/|$)/i, 'follow-ups'],
  [/^\/me\/field-sync(?:\/|$)/i, 'legacy-field-sync'],
  [/^\/me\/field-visits\/sync(?:\/|$)/i, 'field-sync'],
];

export function compatibilityUsage(
  record: (message: string) => void,
): RequestHandler {
  return (req, res, next) => {
    const match = interfaces.find(([pattern]) => pattern.test(req.path));
    if (match) {
      const method = [
        'GET',
        'POST',
        'PUT',
        'PATCH',
        'DELETE',
        'OPTIONS',
        'HEAD',
      ].includes(req.method)
        ? req.method
        : 'OTHER';
      res.once('finish', () => {
        record(
          `interface=${match[1]} method=${method} status=${res.statusCode}`,
        );
      });
    }
    next();
  };
}
