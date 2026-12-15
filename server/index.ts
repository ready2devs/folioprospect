import path from 'node:path';
import express from 'express';
import cors from 'cors';
import { kvConfigured } from './db.js';
import { getKvCredentials, loadEnvFileIfExists, parseDataMode } from './env.js';
import { registerRoutes } from './routes.js';

const mode = parseDataMode(process.argv.slice(2), process.env);
if (mode !== 'auto') {
  process.env.FP_DATA_MODE = mode;
}

if (mode === 'remote') {
  loadEnvFileIfExists(path.resolve(process.cwd(), '.env.local'));
  loadEnvFileIfExists(path.resolve(process.cwd(), '.env'));
  if (!getKvCredentials()) {
    console.error(
      '[FolioProspect API] Modo remoto (dev:live) requiere credenciales de Upstash Redis.\n' +
        'Copiá .env.example a .env.local y completá KV_REST_API_URL y KV_REST_API_TOKEN desde Vercel (Settings -> Environment Variables).'
    );
    process.exit(1);
  }
}

const app = express();
app.use(cors());
app.use(express.json({ limit: '10mb' }));

await registerRoutes(app);

const PORT = Number(process.env.PORT || 5174);
app.listen(PORT, '127.0.0.1', () => {
  const dbLabel = kvConfigured() ? 'PROD (Upstash Redis)' : 'LOCAL (data/db.json)';
  console.log(`[FolioProspect API] listening on http://127.0.0.1:${PORT} | DB: ${dbLabel}`);
});
