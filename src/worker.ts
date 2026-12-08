import { parentPort, workerData } from 'node:worker_threads';
import { Reader } from './core/reader';

export interface WorkerRequest {
  id: number;
  method: 'list' | 'view' | 'trace' | 'step' | 'folderProblem';
  args: string[];
}

export type WorkerMessage =
  | { id: number; result?: unknown; error?: string }
  | { progress: number; run: unknown };

const reader = new Reader((workerData as { claudeDir: string }).claudeDir);

parentPort?.on('message', (request: WorkerRequest) => {
  const reply = (message: WorkerMessage): void => parentPort?.postMessage(message);
  const [a = '', b = '', c = ''] = request.args;
  const work = (): Promise<unknown> => {
    switch (request.method) {
      case 'list':
        return reader.list();
      case 'folderProblem':
        return Promise.resolve(reader.folderProblem());
      case 'view':
        return reader.view(a, (run) => reply({ progress: request.id, run }));
      case 'trace':
        return reader.trace(a, b);
      case 'step':
        return reader.step(a, b, c);
    }
  };
  work().then(
    (result) => reply({ id: request.id, result }),
    (error: unknown) => reply({ id: request.id, error: error instanceof Error ? error.message : String(error) }),
  );
});
