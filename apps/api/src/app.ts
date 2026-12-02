import express from 'express';
import { fileURLToPath } from 'node:url';

export type Example = { id: number; name: string };

export function createApp(database: {
  check: () => Promise<unknown>;
  listExamples: () => Promise<Example[]>;
}) {
  const app = express();

  app.get('/ready', async (_request, response) => {
    try {
      await database.check();
      response.json({ ready: true });
    } catch {
      response.status(503).json({ ready: false });
    }
  });

  app.get('/api/examples', async (_request, response) => {
    try {
      response.json(await database.listExamples());
    } catch {
      response.status(503).json({ error: 'Database unavailable' });
    }
  });

  app.use(express.static(fileURLToPath(new URL('../../web/dist/', import.meta.url))));
  return app;
}
