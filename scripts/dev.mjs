// Runs the Socket.io server (:3001) and the Vite dev server (:5173) together.
import { spawn } from 'node:child_process';

const procs = [
  spawn('npm', ['run', 'dev', '--prefix', 'server'], { stdio: 'inherit', shell: true }),
  spawn('npm', ['run', 'dev', '--prefix', 'client'], { stdio: 'inherit', shell: true }),
];

let shuttingDown = false;
const shutdown = () => {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const p of procs) {
    try {
      p.kill('SIGTERM');
    } catch {
      /* ignore */
    }
  }
  setTimeout(() => process.exit(0), 500);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
for (const p of procs) p.on('exit', () => shutdown());
