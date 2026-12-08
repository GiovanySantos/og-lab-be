import express, { Router } from 'express';
import request from 'supertest';
import { createEnvironmentRouter, environmentKeyOf, environmentOf } from '../environment-selection.js';

describe('environmentKeyOf', () => {
  it.each(['prod', 'beta', 'local'] as const)('names %s', (key) => {
    expect(environmentKeyOf(key)).toBe(key);
  });

  it.each(['', 'PROD', 'staging', 'prod ', 'constructor', '__proto__', 'toString', 'hasOwnProperty'])(
    'refuses %j, including names of object members',
    (value) => {
      expect(environmentKeyOf(value)).toBeNull();
    },
  );
});

describe('createEnvironmentRouter', () => {
  function app(fallback: 'local' | null) {
    const served = (name: string): Router =>
      Router().get('/where', (_request, response) => {
        response.json({ name, environment: environmentOf(response) });
      });
    const composed = express();

    composed.use(
      createEnvironmentRouter({ environments: { prod: served('prod'), beta: served('beta') }, fallback }),
    );
    composed.use((_request, response) => {
      response.status(404).json({ environment: environmentOf(response) });
    });

    return composed;
  }

  it('hands the request to the router its x-env-id names', async () => {
    await request(app(null)).get('/where').set('x-env-id', 'beta').expect(200, { name: 'beta', environment: 'beta' });
  });

  it.each(['staging', 'local', 'constructor', '__proto__', 'toString'])(
    'falls through to 404 for %j, selecting nothing',
    async (header) => {
      await request(app(null)).get('/where').set('x-env-id', header).expect(404, { environment: '-' });
    },
  );

  it('falls through without the header and no fallback', async () => {
    await request(app(null)).get('/where').expect(404, { environment: '-' });
  });

  it('falls through when the fallback has no router', async () => {
    await request(app('local')).get('/where').expect(404, { environment: '-' });
  });
});
