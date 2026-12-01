import express from 'express';
import request from 'supertest';
import { compatibilityUsage } from './compatibility-usage.middleware';

describe('compatibility usage logging', () => {
  it('counts completed requests by interface without recording request data', async () => {
    const app = express();
    const events: string[] = [];
    app.use(
      '/v1',
      compatibilityUsage((message) => events.push(message)),
    );
    app.use((_req, res) => res.sendStatus(403));
    const cases = [
      [
        '/employment-letters/documents/42/download?token=private',
        'legacy-letter-download',
      ],
      ['/Employment-Letters/employees/17/history', 'legacy-letters'],
      ['/letters/verification/private', 'letters'],
      ['/attendance/devices/42', 'legacy-devices'],
      ['/access-control/attendance-devices', 'devices'],
      ['/me/field-follow-ups/42/complete', 'legacy-follow-ups'],
      ['/me/field-visits/follow-ups/list', 'follow-ups'],
      ['/me/field-sync/private', 'legacy-field-sync'],
      ['/me/field-visits/sync/private', 'field-sync'],
    ];
    for (const [path] of cases) {
      await request(app)
        .post('/v1' + path)
        .set('Authorization', 'private')
        .expect(403);
    }
    await request(app).get('/v1/me/field-sync-other').expect(403);
    await request(app).get('/other/me/field-sync').expect(403);
    expect(events).toEqual(
      cases.map(([, label]) => `interface=${label} method=POST status=403`),
    );
  });
});
