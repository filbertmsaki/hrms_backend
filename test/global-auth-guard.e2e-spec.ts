process.env.DB_HOST = process.env.DB_HOST ?? 'localhost';
process.env.DB_PORT = process.env.DB_PORT ?? '5432';
process.env.DB_USERNAME = process.env.DB_USERNAME ?? 'postgres';
process.env.DB_PASSWORD = process.env.DB_PASSWORD ?? 'postgres';
process.env.DB_NAME = process.env.DB_NAME ?? 'hrms_test_db';

import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import { METHOD_METADATA } from '@nestjs/common/constants';
import { MetadataScanner, ModulesContainer, Reflector } from '@nestjs/core';
import request from 'supertest';
import type { App } from 'supertest/types';
import { createE2eApp } from './helpers/create-e2e-app';
import { CompanyActionGuard } from '../src/common/authorization/company-action.guard';
import { SecurityEventsService } from '../src/modules/security/security-events.service';

describe('Global auth guard defaults (e2e)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await createE2eApp();
  });

  afterAll(async () => {
    await app.close();
  });

  it('keeps public endpoints reachable without a bearer token', async () => {
    await request(app.getHttpServer() as App)
      .get('/api/health/live')
      .unset('Authorization')
      .expect(200);

    await request(app.getHttpServer() as App)
      .post('/api/auth/login')
      .send({
        email: 'nobody@example.com',
        password: 'wrong-password',
      })
      .expect(401);
  });

  it('denies a protected endpoint without a bearer token', async () => {
    await request(app.getHttpServer() as App)
      .get('/api/users/me')
      .unset('Authorization')
      .expect(401);
    await request(app.getHttpServer() as App)
      .get('/api/profile-photos/1/employee-1.webp')
      .unset('Authorization')
      .expect(401);
  });

  it('requires a provider signature for delivery receipts', async () => {
    await request(app.getHttpServer() as App)
      .post('/api/notifications/provider-receipts/email')
      .send({
        companyId: 1,
        eventId: 'unsigned-receipt',
        reference: 'receipt-fixture',
        status: 'DELIVERED',
      })
      .expect(401);
  });

  it('classifies every registered HTTP route or rejects the inventory test', () => {
    const guard = new CompanyActionGuard(
      app.get(Reflector),
      app.get(SecurityEventsService),
    );
    const scanner = new MetadataScanner();
    const unclassified: string[] = [];
    let routes = 0;
    for (const module of app.get(ModulesContainer).values()) {
      for (const { metatype: controller } of module.controllers.values()) {
        if (!controller) continue;
        const prototype = controller.prototype as Record<
          string,
          (...args: never[]) => unknown
        >;
        for (const method of scanner.getAllMethodNames(prototype)) {
          const handler = prototype[method];
          if (!Reflect.hasMetadata(METHOD_METADATA, handler)) continue;
          routes++;
          if (!guard.routePolicy(controller, handler)) {
            unclassified.push(`${controller.name}.${method}`);
          }
        }
      }
    }
    expect(routes).toBeGreaterThan(1000);
    expect(unclassified.sort()).toEqual([]);
  });
});
