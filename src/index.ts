import { systemClock } from './clients/system-clock.js';
import { composeApplication } from './composition.js';

/** An empty `PORT`, as `.env` writes `PORT=`, counts as absent. */
const configuredPort: string = process.env['PORT']?.trim() ?? '';
const port: number = configuredPort === '' ? 3000 : Number(configuredPort);
const app = composeApplication(process.env, { fetch, clock: systemClock });

// Development listens on the loopback only; elsewhere Node's default, every interface.
if (process.env['NODE_ENV'] === 'development') {
  app.listen(port, '127.0.0.1', () => {
    console.info(`Server running at http://127.0.0.1:${String(port)}`);
  });
} else {
  app.listen(port, () => {
    console.info(`Server running at http://localhost:${String(port)}`);
  });
}
