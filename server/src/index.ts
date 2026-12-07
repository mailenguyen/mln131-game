import express from 'express';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { Server } from 'socket.io';
import type { Question } from '../../shared/types';
import { validateQuestions } from '../../shared/questions';
import { RoomManager } from './rooms';
import { registerHandlers } from './handlers';

const PORT = Number(process.env.PORT) || 3001;

// ---- Load the decoupled default question bank --------------------------------
const questionsFile = path.resolve(__dirname, '../../shared/questions.json');
let defaultQuestions: Question[] = [];
try {
  const parsed = validateQuestions(JSON.parse(fs.readFileSync(questionsFile, 'utf8')));
  if (!parsed.ok) {
    console.error(`❌ shared/questions.json không hợp lệ: ${parsed.error}`);
    process.exit(1);
  }
  defaultQuestions = parsed.questions;
  console.log(`📄 Loaded ${defaultQuestions.length} default questions from shared/questions.json`);
} catch (err) {
  console.error('❌ Could not read shared/questions.json:', err);
  process.exit(1);
}

// ---- HTTP (serves the built client in production) ---------------------------
const app = express();
app.get('/healthz', (_req, res) => res.json({ ok: true }));
const dist = process.env.CLIENT_DIST ? path.resolve(process.env.CLIENT_DIST) : path.resolve(__dirname, '../../client/dist'); // CLIENT_DIST lets a test server serve a candidate build
if (fs.existsSync(path.join(dist, 'index.html'))) {
  app.use(express.static(dist));
  app.get('*', (_req, res) => res.sendFile(path.join(dist, 'index.html')));
} else {
  app.get('/', (_req, res) =>
    res
      .type('text')
      .send('Duck racing API is running. Client build not found — run `npm run build` (or use `npm run dev` with Vite on :5173).'),
  );
}

const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' },
  pingInterval: 10_000,
  pingTimeout: 20_000,
  maxHttpBufferSize: 2_000_000,
});

const manager = new RoomManager(io, defaultQuestions);
io.on('connection', (socket) => registerHandlers(io, manager, socket));

server.listen(PORT, '0.0.0.0', () => {
  console.log(`🦆 Duck racing server listening on http://0.0.0.0:${PORT}`);
});

function shutdown() {
  console.log('\nShutting down…');
  manager.destroyAll();
  io.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
