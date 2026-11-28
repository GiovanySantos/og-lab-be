import express, { type Express } from 'express';
import type { Infrastructure } from '../composition.js';
import { createServer } from 'node:http';

describe('application entry point', () => {
  const originalPort = process.env['PORT'];
  const portCases: ReadonlyArray<{
    label: string;
    port: string | undefined;
    expectedPort: number;
  }> = [
    { label: 'the default port', port: undefined, expectedPort: 3000 },
    { label: 'the default port when PORT is empty', port: '', expectedPort: 3000 },
    { label: 'the default port when PORT is blank', port: ' ', expectedPort: 3000 },
    { label: 'the configured port', port: '4317', expectedPort: 4317 },
  ];

  afterEach(() => {
    if (originalPort === undefined) {
      delete process.env['PORT'];
    } else {
      process.env['PORT'] = originalPort;
    }

    jest.resetModules();
    jest.dontMock('../composition.js');
    jest.restoreAllMocks();
  });

  it.each(portCases)('starts the composed application on $label', ({ port, expectedPort }) => {
    const app = express();
    const listen = jest.spyOn(app, 'listen').mockReturnValue(createServer());
    const log = jest.spyOn(console, 'info').mockImplementation(() => undefined);
    const composeApplication = jest.fn<Express, [NodeJS.ProcessEnv, Infrastructure]>(() => app);

    if (port === undefined) {
      delete process.env['PORT'];
    } else {
      process.env['PORT'] = port;
    }

    jest.isolateModules(() => {
      jest.doMock('../composition.js', () => ({ composeApplication }));
      jest.requireActual('../index.js');
    });

    const [environment, infrastructure] = composeApplication.mock.calls[0] ?? [];

    expect(environment).toBe(process.env);
    expect(infrastructure?.fetch).toBe(fetch);
    expect(infrastructure?.zoomUrls).toBeUndefined();
    expect(Math.abs((infrastructure?.clock.now() ?? 0) - Date.now())).toBeLessThan(1_000);
    expect(listen).toHaveBeenCalledWith(expectedPort, expect.any(Function));

    const onListening = listen.mock.calls[0]?.[1];

    if (typeof onListening === 'function') {
      onListening();
    }

    expect(log).toHaveBeenCalledWith(`Server running at http://localhost:${String(expectedPort)}`);
  });
});
