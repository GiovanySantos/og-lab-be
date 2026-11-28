import { systemClock } from './clients/system-clock.js';
import { composeApplication } from './composition.js';

/** An empty `PORT`, as `.env` writes `PORT=`, counts as absent. */
const configuredPort: string = process.env['PORT']?.trim() ?? '';
const port: number = configuredPort === '' ? 3000 : Number(configuredPort);

composeApplication(process.env, { fetch, clock: systemClock }).listen(port, () => {
  console.info(`Server running at http://localhost:${String(port)}`);
});
