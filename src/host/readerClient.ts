import { Worker } from 'node:worker_threads';
import type * as vscode from 'vscode';
import type { RunView } from '../shared/types';
import type { WorkerMessage, WorkerRequest } from '../worker';

/** All disk work happens on a worker so large transcripts can never stall the shared extension host. */
export class ReaderClient implements vscode.Disposable {
  private worker: Worker | undefined;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; onProgress?: (run: RunView) => void }>();

  constructor(private readonly script: string, private readonly claudeDir: () => string) {}

  private ensure(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(this.script, { workerData: { claudeDir: this.claudeDir() } });
    worker.on('message', (message: WorkerMessage) => {
      if ('progress' in message) {
        this.pending.get(message.progress)?.onProgress?.(message.run as RunView);
        return;
      }
      const call = this.pending.get(message.id);
      this.pending.delete(message.id);
      if (message.error) call?.reject(new Error(message.error));
      else call?.resolve(message.result);
    });
    const fail = (error: Error): void => {
      // A worker replaced by restart() must not take the new one's calls down with it.
      if (this.worker !== worker) return;
      this.rejectPending(error);
      this.worker = undefined;
    };
    worker.on('error', fail);
    worker.on('exit', () => fail(new Error('Reader stopped')));
    this.worker = worker;
    return worker;
  }

  call<T>(method: WorkerRequest['method'], args: string[], onProgress?: (run: RunView) => void): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, onProgress });
      this.ensure().postMessage({ id, method, args } satisfies WorkerRequest);
    });
  }

  private rejectPending(error: Error): void {
    for (const call of this.pending.values()) call.reject(error);
    this.pending.clear();
  }

  restart(): void {
    const old = this.worker;
    this.worker = undefined;
    void old?.terminate();
    this.rejectPending(new Error('Reader restarted'));
  }

  dispose(): void {
    this.restart();
  }
}
