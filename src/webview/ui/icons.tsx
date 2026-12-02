import type { AgentStatus, Kind } from '../../shared/types';

const PATHS: Record<Kind, string> = {
  command: 'M2.5 4l3.5 3.500-3.500 3.500M8 12h5.500',
  read: 'M4 2h5.500L12.500 5v9H4zM9.500 2v3h3M6.500 8h4M6.500 10.500h4',
  edit: 'M10.500 2.500l3 3L6 13l-3.500.500L3 10zM9 4l3 3',
  search: 'M7 11.500a4.500 4.500 0 1 0 0-9 4.500 4.500 0 0 0 0 9zM10.300 10.300L14 14',
  web: 'M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12zM2 8h12M8 2c2 1.700 2.800 3.700 2.800 6S10 12.300 8 14c-2-1.700-2.800-3.700-2.800-6S6 3.700 8 2z',
  browser: 'M2 3h12v10H2zM2 6h12M4 4.500h.1M6 4.500h.1',
  agent: 'M4 3.500a1.500 1.500 0 1 0 0 .01M4 12.500a1.500 1.500 0 1 0 0 .01M12 8a1.500 1.500 0 1 0 0 .01M4 5v6M4 6.500c0 1.500 2 1.500 6.500 1.500',
  output: 'M3 8.500l3 3 7-7.500',
  other: 'M8 5.500a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5zM8 2v2M8 12v2M2 8h2M12 8h2',
};

export function KindIcon({ kind }: { kind: Kind }) {
  return (
    <svg class={`icon kind-${kind}`} viewBox="0 0 16 16" aria-hidden="true">
      <path d={PATHS[kind]} />
    </svg>
  );
}

const STATUS_PATHS: Partial<Record<AgentStatus, string>> = {
  done: 'M4.500 8.300l2.300 2.300 4.700-5',
  reused: 'M11.500 6.500A3.800 3.800 0 0 0 4.800 6M4.500 9.500A3.800 3.800 0 0 0 11.200 10M4.800 3.800V6H7M11.200 12.200V10H9',
  failed: 'M5.500 5.500l5 5M10.500 5.500l-5 5',
  stopped: 'M5.800 5.800h4.400v4.400H5.800z',
  retried: 'M5 8h6',
};

export const STATUS_WORDS: Record<AgentStatus, string> = {
  running: 'Running',
  done: 'Done',
  reused: 'Reused',
  failed: 'Failed',
  stopped: 'Stopped',
  retried: 'Retried',
};

export function StatusGlyph({ status }: { status: AgentStatus | 'waiting' }) {
  const label = status === 'waiting' ? 'Not started' : STATUS_WORDS[status];
  return (
    <svg class={`glyph status-${status}`} viewBox="0 0 16 16" role="img" aria-label={label}>
      <title>{label}</title>
      {status === 'running'
        ? <circle class="spin" cx="8" cy="8" r="6" />
        : <circle cx="8" cy="8" r="6.500" />}
      {status !== 'running' && status !== 'waiting' && <path d={STATUS_PATHS[status]} />}
    </svg>
  );
}
