import express, { type Express } from 'express';
import type { Infrastructure } from '../composition.js';
import { createServer } from 'node:http';

describe('application entry point', () => {
  const originalPort = process.env['PORT'];
  const originalNodeEnv = process.env['NODE_ENV'];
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
    restore('PORT', originalPort);
    restore('NODE_ENV', originalNodeEnv);
    jest.resetModules();
    jest.dontMock('../composition.js');
    jest.restoreAllMocks();
  });

  function restore(name: 'PORT' | 'NODE_ENV', value: string | undefined): void {
    if (value === undefined) {
      Reflect.deleteProperty(process.env, name);
    } else {
      process.env[name] = value;
    }
  }

  /** Loads the entry point with a stubbed composition and returns its listen call. */
  function start(): {
    composeApplication: jest.Mock<Express, [NodeJS.ProcessEnv, Infrastructure]>;
    listenArguments: readonly (string | number | (() => void))[];
    log: jest.SpyInstance;
  } {
    const app = express();
    const listen = jest.spyOn(app, 'listen').mockReturnValue(createServer());
    const log = jest.spyOn(console, 'info').mockImplementation(() => undefined);
    const composeApplication = jest.fn<Express, [NodeJS.ProcessEnv, Infrastructure]>(() => app);

    jest.isolateModules(() => {
      jest.doMock('../composition.js', () => ({ composeApplication }));
      jest.requireActual('../index.js');
    });

    expect(listen).toHaveBeenCalledTimes(1);

    const listenArguments: readonly (string | number | (() => void))[] = listen.mock.calls[0] ?? [];
    const onListening = listenArguments.at(-1);

    if (typeof onListening === 'function') {
      onListening();
    }

    return { composeApplication, listenArguments, log };
  }

  it.each(portCases)('starts the composed application on $label', ({ port, expectedPort }) => {
    restore('PORT', port);

    const { composeApplication, listenArguments, log } = start();
    const [environment, infrastructure] = composeApplication.mock.calls[0] ?? [];

    expect(environment).toBe(process.env);
    expect(infrastructure?.fetch).toBe(fetch);
    expect(infrastructure?.zoomUrls).toBeUndefined();
    expect(Math.abs((infrastructure?.clock.now() ?? 0) - Date.now())).toBeLessThan(1_000);
    expect(listenArguments).toEqual([expectedPort, expect.any(Function)]);
    expect(log).toHaveBeenCalledWith(`Server running at http://localhost:${String(expectedPort)}`);
  });

  it('listens on 127.0.0.1 only when NODE_ENV is development', () => {
    restore('PORT', '4317');
    restore('NODE_ENV', 'development');

    const { listenArguments, log } = start();

    expect(listenArguments).toEqual([4317, '127.0.0.1', expect.any(Function)]);
    expect(log).toHaveBeenCalledWith('Server running at http://127.0.0.1:4317');
  });

  it.each(['production', 'test', undefined])(
    'keeps the default interfaces when NODE_ENV is %s',
    (nodeEnv) => {
      restore('PORT', '4317');
      restore('NODE_ENV', nodeEnv);

      expect(start().listenArguments).toEqual([4317, expect.any(Function)]);
    },
  );
});
