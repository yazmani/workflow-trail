/** What the Workflow tool reported when it started a run: the only record of a run's name before it ends. */
export interface Launch {
  name?: string;
  summary?: string;
  scriptPath?: string;
}

/** Finds the Workflow tool's launch records in a piece of session transcript. */
export function launchesIn(text: string): Map<string, Launch> {
  const found = new Map<string, Launch>();
  for (const line of text.split('\n')) {
    if (!line.includes('"toolUseResult"') || !line.includes('"runId"')) continue;
    try {
      const result = (JSON.parse(line) as { toolUseResult?: Record<string, unknown> }).toolUseResult;
      const runId = typeof result?.runId === 'string' ? result.runId : undefined;
      if (!runId) continue;
      const text = (key: string): string | undefined => (typeof result![key] === 'string' && result![key] ? (result![key] as string) : undefined);
      found.set(runId, { name: text('workflowName'), summary: text('summary'), scriptPath: text('scriptPath') });
    } catch {
      // A line cut at the start of the scanned piece, or not JSON at all.
    }
  }
  return found;
}
