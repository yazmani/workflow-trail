/** Small, forgiving file reads: a missing or half-written file reads as empty rather than throwing. */
import { promises as fs } from 'node:fs';

export const parseLines = <T>(text: string): T[] => {
  const out: T[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line) as T);
    } catch {
      // A line still being written; it will be complete on the next read.
    }
  }
  return out;
};
export const readJson = async <T>(file: string): Promise<T | undefined> => {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8')) as T;
  } catch {
    return undefined;
  }
};
export const listDir = async (dir: string): Promise<string[]> => {
  try {
    return await fs.readdir(dir);
  } catch {
    return [];
  }
};
export const mtime = async (file: string): Promise<number> => {
  try {
    return (await fs.stat(file)).mtimeMs;
  } catch {
    return 0;
  }
};

export const readTail = async (file: string, bytes: number): Promise<string> => {
  try {
    const handle = await fs.open(file, 'r');
    try {
      const { size } = await handle.stat();
      const length = Math.min(size, bytes);
      const buffer = Buffer.alloc(length);
      await handle.read(buffer, 0, length, size - length);
      return buffer.toString('utf8');
    } finally {
      await handle.close();
    }
  } catch {
    return '';
  }
};
export const fileTimes = async (file: string): Promise<{ born: number; changed: number } | undefined> => {
  try {
    const stat = await fs.stat(file);
    return { born: stat.birthtimeMs || stat.mtimeMs, changed: stat.mtimeMs };
  } catch {
    return undefined;
  }
};

export const birthTime = async (file: string): Promise<number> => {
  try {
    const stat = await fs.stat(file);
    return stat.birthtimeMs || stat.mtimeMs;
  } catch {
    return 0;
  }
};
