import express from 'express';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';

app.get('/js/rider-maps-config.js', (_req, res, next) => {
  const mapboxToken = (process.env.MAPBOX_ACCESS_TOKEN || '').trim();
  if (!mapboxToken) return next();
  res.type('application/javascript').send(
    `window.PAPALITA_RIDER_MAPS = Object.assign({}, window.PAPALITA_RIDER_MAPS, ${JSON.stringify({ mapboxToken })});`
  );
});

app.use(express.static(__dirname, {
  extensions: ['html'],
  index: 'index.html',
}));

app.get('/', (_req, res) => {
  res.sendFile(join(__dirname, 'index.html'));
});

app.listen(PORT, HOST, () => {
  console.log(`Papalita Rider listening on http://${HOST}:${PORT}`);
});
