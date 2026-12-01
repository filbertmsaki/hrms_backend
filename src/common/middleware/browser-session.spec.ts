import {
  Body,
  Controller,
  Get,
  INestApplication,
  Post,
  Req,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { JwtService } from '@nestjs/jwt';
import { json, type Request } from 'express';
import request from 'supertest';
import {
  BrowserSessionInterceptor,
  browserAccessToken,
  browserSessionTransport,
} from './browser-session';

const origin = 'http://localhost:3000';
const jwt = new JwtService({ secret: 'isolated-browser-transport-test' });
const pair = {
  access_token: jwt.sign({ sub: 7, companyId: 9 }, { expiresIn: '5m' }),
  refresh_token: jwt.sign({ sub: 7, type: 'refresh' }, { expiresIn: '1h' }),
};
@Controller()
class Fixture {
  @Post('auth/login') login() {
    return pair;
  }
  @Get('actor') actor(@Req() req: Request) {
    return {
      verified: req.get('authorization') === 'Bearer ' + pair.access_token,
    };
  }
  @Post('auth/refresh') refresh(@Body('refresh_token') value: string) {
    return { verified: value === pair.refresh_token };
  }
  @Post('auth/logout') logout() {
    return { success: true };
  }
}
describe('browser cookie session transport', () => {
  let app: INestApplication;
  beforeAll(async () => {
    const mod = await Test.createTestingModule({
      controllers: [Fixture],
    }).compile();
    app = mod.createNestApplication();
    app.use(json());
    app.setGlobalPrefix('api');
    app.use('/api', browserSessionTransport(origin));
    app.useGlobalInterceptors(new BrowserSessionInterceptor());
    await app.init();
  });
  afterAll(() => app.close());

  it('keeps native bearer responses and rejects an untrusted browser origin', async () => {
    const api = request(app.getHttpServer());
    expect((await api.post('/api/auth/login').expect(201)).body).toEqual(pair);
    await api
      .post('/api/auth/login')
      .set('X-HRMS-Web-Session', '1')
      .set('Origin', 'https://other.example')
      .expect(403);
  });

  it('binds public references to HttpOnly credentials for REST, refresh and WebSocket use', async () => {
    const api = request(app.getHttpServer());
    const login = await api
      .post('/api/auth/login')
      .set('X-HRMS-Web-Session', '1')
      .set('Origin', origin)
      .expect(201);
    const cookies = login.get('Set-Cookie') as unknown as string[];
    expect(cookies).toHaveLength(2);
    for (const line of cookies)
      for (const attr of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/'])
        expect(line).toContain(attr);
    const jar = cookies.map((line) => line.split(';')[0]).join('; ');
    const publicAccess = String(login.body.access_token),
      publicRefresh = String(login.body.refresh_token);
    expect(login.text).not.toContain(pair.access_token);
    expect(login.text).not.toContain(pair.refresh_token);
    expect(browserAccessToken(publicAccess, jar)).toBe(pair.access_token);
    expect(browserAccessToken(publicAccess + 'x', jar)).toBeNull();
    const access = 'Bearer ' + publicAccess;
    await api
      .get('/api/actor')
      .set('Authorization', access)
      .set('Sec-Fetch-Site', 'same-origin')
      .expect(401);
    await api
      .get('/api/actor')
      .set('Authorization', access)
      .set('Cookie', jar)
      .set('Sec-Fetch-Site', 'same-origin')
      .expect(200, { verified: true });
    await api
      .post('/api/auth/refresh')
      .set('Origin', origin)
      .set('Cookie', jar)
      .send({ refresh_token: publicRefresh })
      .expect(201, { verified: true });
    await api
      .post('/api/auth/refresh')
      .set('Origin', 'https://other.example')
      .set('Cookie', jar)
      .send({ refresh_token: publicRefresh })
      .expect(403);
    const logout = await api
      .post('/api/auth/logout')
      .set('Origin', origin)
      .set('Cookie', jar)
      .set('Authorization', access)
      .expect(201);
    expect(logout.get('Set-Cookie')).toHaveLength(2);
    const refreshOnly = cookies
      .find((line) => line.startsWith('__Host-hrms-refresh='))!
      .split(';')[0];
    const expired = await api
      .post('/api/auth/logout')
      .set('Origin', origin)
      .set('Cookie', refreshOnly)
      .set('Authorization', access)
      .send({ refresh_token: publicRefresh })
      .expect(401);
    expect(expired.get('Set-Cookie')).toHaveLength(2);
    const stale = await api
      .post('/api/auth/logout')
      .set('Origin', origin)
      .set('Cookie', refreshOnly)
      .set('Authorization', access)
      .send({ refresh_token: publicRefresh + 'x' })
      .expect(401);
    expect(stale.get('Set-Cookie')).toBeUndefined();
  });
});
