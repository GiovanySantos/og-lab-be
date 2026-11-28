import { systemClock } from './clients/system-clock.js';
import { composeApplication } from './composition.js';

const port = Number(process.env['PORT'] ?? 3000);

composeApplication(process.env, { fetch, clock: systemClock }).listen(port, () => {
  console.info(`Server running at http://localhost:${String(port)}`);
});
