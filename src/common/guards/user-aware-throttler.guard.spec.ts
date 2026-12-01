import { Controller, Get, INestApplication } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { Throttle, ThrottlerModule } from '@nestjs/throttler';
import request from 'supertest';
import { UserAwareThrottlerGuard } from './user-aware-throttler.guard';

@Controller()
class TestController {
  @Get('login')
  @Throttle({ default: { limit: 2, ttl: 60000 } })
  login() {
    return 'ok';
  }
}

describe('anonymous rate limiting', () => {
  let app: INestApplication;
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot([{ ttl: 60000, limit: 100 }])],
      controllers: [TestController],
      providers: [{ provide: APP_GUARD, useClass: UserAwareThrottlerGuard }],
    }).compile();
    app = module.createNestApplication();
    await app.init();
  });
  afterAll(async () => {
    await app.close();
  });
  it('enforces one IP bucket even when cookies are changed or omitted', async () => {
    await request(app.getHttpServer())
      .get('/login')
      .set('Cookie', 'hrms_throttle_id=first')
      .expect(200);
    await request(app.getHttpServer())
      .get('/login')
      .set('Cookie', 'hrms_throttle_id=second')
      .expect(200);
    await request(app.getHttpServer()).get('/login').expect(429);
  });
});
