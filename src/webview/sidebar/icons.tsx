/** The sidebar's icons and run status glyphs. */
import type { RunStatus } from '../../shared/types';

const PATHS = {
  search: 'M7 11.500a4.500 4.500 0 1 0 0-9 4.500 4.500 0 0 0 0 9zM10.300 10.300L14 14',
  pin: 'M8 10.500V14.500M5 2h6M6 2v4L4 9.500h8L10 6V2',
  copy: 'M5.500 5.500h7v8h-7zM3.500 10.500v-8h7',
  folder: 'M2 4h4l1.500 1.500H14V13H2z',
  script: 'M4 2h5.500L12.500 5v9H4zM9.500 2v3h3M7 8.500L5.500 10 7 11.500M9.500 8.500L11 10l-1.500 1.500',
  chevron: 'M6 4l4 4-4 4',
  bell: 'M4 11V7a4 4 0 0 1 8 0v4l1 1.500H3zM6.500 14h3',
  bellOff: 'M4 11V7a4 4 0 0 1 6.500-3.100M12 7v4l1 1.500H3M6.500 14h3M2.500 2.500l11 11',
  bellDot: 'M4 11V7a4 4 0 0 1 8 0v4l1 1.500H3zM6.500 14h3M12.500 3.500h.1',
  gear: 'M8 5.500a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5zM8 1.500v2M8 12.500v2M1.500 8h2M12.500 8h2M3.400 3.400l1.400 1.400M11.200 11.200l1.400 1.400M3.400 12.600l1.400-1.400M11.200 4.800l1.400-1.400',
  list: 'M2.500 4h11M2.500 8h11M2.500 12h11',
  clock: 'M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12zM8 4.500V8l2.500 1.500',
  x: 'M4.500 4.500l7 7M11.500 4.500l-7 7',
  warn: 'M8 2.500l6 11H2zM8 7v3M8 12v.1',
  open: 'M9 2.500h4.500V7M13.500 2.500L7.500 8.500M12 9.500v4H2.500V4h4',
  bolt: 'M9 1.500L3.500 9H8l-1 5.500L12.500 7H8z',
  hourglass: 'M4.500 2h7M4.500 14h7M5.500 2c0 3 5 3 5 6s-5 3-5 6M10.500 2c0 3-5 3-5 6s5 3 5 6',
  refresh: 'M13 3v3.500H9.500M3 13V9.500h3.500M12.400 6.500A5 5 0 0 0 3.600 6M3.600 9.500a5 5 0 0 0 8.800.500',
  spark: 'M8 2v3M8 11v3M2 8h3M11 8h3M4 4l2 2M10 10l2 2M4 12l2-2M10 6l2-2',
  layers: 'M8 2l6 3-6 3-6-3zM2 8l6 3 6-3M2 11l6 3 6-3',
  check: 'M3.500 8.500l3 3 6-7',
  gauge: 'M2.500 11.500a5.500 5.500 0 1 1 11 0M8 11.500l2.500-3.500M4 11.500h.1M12 11.500h.1',
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, class: extra }: { name: IconName; class?: string }) {
  return (
    <svg class={`ico ${extra ?? ''}`} viewBox="0 0 16 16" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}

const RUN_WORDS: Record<RunStatus, string> = {
  running: 'Running',
  completed: 'Finished',
  failed: 'Failed',
  stopped: 'Stopped',
  interrupted: 'Never finished',
};
export const runWord = (status: RunStatus): string => RUN_WORDS[status];

/** A run's state at a glance; a finished run that lost agents keeps its check but gains a warning notch. */
export function RunGlyph({ status, warn }: { status: RunStatus; warn?: boolean }) {
  return (
    <svg class={`rglyph rg-${status}${warn ? ' rg-warn' : ''}`} viewBox="0 0 16 16" role="img" aria-label={RUN_WORDS[status]}>
      {status === 'running' ? (
        <>
          <circle class="rg-track" cx="8" cy="8" r="6" />
          <circle class="rg-spin" cx="8" cy="8" r="6" />
          <circle class="rg-core" cx="8" cy="8" r="2" />
        </>
      ) : (
        <circle cx="8" cy="8" r="6.500" />
      )}
      {status === 'completed' && <path d="M5 8.300l2 2 4-4.500" />}
      {status === 'failed' && <path d="M5.700 5.700l4.600 4.600M10.300 5.700l-4.600 4.600" />}
      {status === 'stopped' && <path d="M6 6h4v4H6z" />}
      {status === 'interrupted' && <path d="M6.500 5.500v5M9.500 5.500v5" />}
      {warn && status === 'completed' && <circle class="rg-notch" cx="13" cy="3" r="2.600" />}
    </svg>
  );
}
