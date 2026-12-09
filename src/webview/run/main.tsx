/** The run panel: the run bar, the timeline, and the summary or the inspector below it. */
import { render } from 'preact';
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import type { AgentSummary, AgentTrace, FromWebview, RunView, StepDetail, ToWebview } from '../../shared/types';
import { Inspector } from './inspector';
import { RunPanel } from './summary';
import { RunBar } from './runbar';
import { Timeline } from './timeline';
import '../ui/fonts.css';
import './run.css';

interface VsCodeApi {
  postMessage(message: FromWebview): void;
  getState(): SavedState | undefined;
  setState(state: SavedState): void;
}
interface SavedState {
  runId?: string;
  agentId?: string | null;
  chartHeight?: number;
}

declare function acquireVsCodeApi(): VsCodeApi;
const vscode = acquireVsCodeApi();

function App() {
  const saved = useRef(vscode.getState());
  const [run, setRun] = useState<RunView | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [agentId, setAgentId] = useState<string | null>(saved.current?.agentId ?? null);
  const [stepId, setStepId] = useState<string | null>(null);
  const [chartHeight, setChartHeight] = useState<number | null>(saved.current?.chartHeight ?? null);
  const [trace, setTrace] = useState<AgentTrace | null>(null);
  const [now, setNow] = useState(Date.now());
  const waiting = useRef(new Map<number, (detail: StepDetail) => void>());
  const nextReq = useRef(1);
  const runIdRef = useRef<string | null>(null);

  useEffect(() => {
    const onMessage = (event: MessageEvent<ToWebview>): void => {
      const data = event.data;
      if (data.type === 'run') {
        if (runIdRef.current && runIdRef.current !== data.run.id) {
          setAgentId(null);
          setStepId(null);
          setTrace(null);
        }
        runIdRef.current = data.run.id;
        setRun(data.run);
        setMessage(null);
      } else if (data.type === 'trace') {
        setTrace((held) => (held?.agentId === data.trace.agentId && held.version === data.trace.version ? held : data.trace));
      } else if (data.type === 'step') {
        waiting.current.get(data.reqId)?.(data.detail);
        waiting.current.delete(data.reqId);
      } else if (data.type === 'select') {
        setAgentId(data.agentId);
        setStepId(null);
        setTrace(null);
      } else if (data.type === 'empty') {
        setRun(null);
        runIdRef.current = null;
        setMessage(data.message);
      }
    };
    window.addEventListener('message', onMessage);
    vscode.postMessage({ type: 'ready', runId: saved.current?.runId });
    return () => window.removeEventListener('message', onMessage);
  }, []);

  useEffect(() => {
    if (run?.status !== 'running') return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [run?.status]);

  const runId = run?.id;
  useEffect(() => {
    if (!runId) return;
    vscode.postMessage({ type: 'trace', runId, agentId });
  }, [runId, agentId]);
  useEffect(() => {
    if (runId) vscode.setState({ runId, agentId, chartHeight: chartHeight ?? undefined });
  }, [runId, agentId, chartHeight]);

  const toggleAgent = useCallback((id: string) => {
    setAgentId((held) => (held === id ? null : id));
    setStepId(null);
    setTrace(null);
  }, []);
  const pickAgent = useCallback((id: string) => {
    // Picking the agent already shown asks for nothing new, so its trace must stay.
    if (agentIdRef.current !== id) setTrace(null);
    setAgentId(id);
    setStepId(null);
  }, []);
  const pickCall = useCallback((id: string, step: string) => {
    if (agentIdRef.current !== id) setTrace(null);
    setAgentId(id);
    setStepId(step);
  }, []);
  const load = useCallback((stepId: string): Promise<StepDetail> => {
    const reqId = nextReq.current++;
    return new Promise((resolve) => {
      waiting.current.set(reqId, resolve);
      vscode.postMessage({ type: 'step', reqId, runId: runIdRef.current ?? '', agentId: agentIdRef.current ?? '', stepId });
    });
  }, []);
  const agentIdRef = useRef(agentId);
  agentIdRef.current = agentId;
  const openFile = useCallback((path: string, line?: number) => vscode.postMessage({ type: 'openFile', path, line }), []);

  if (message) return <div class="empty"><p>{message}</p></div>;
  if (!run) return <div class="empty"><p class="muted">Opening run…</p></div>;

  const everyone = run.phases.flatMap((p) => p.agents);
  const agent = everyone.find((a) => a.id === agentId) ?? null;
  const attemptsOf = (a: AgentSummary): AgentSummary[] => {
    const final = a.replacedBy ?? a.id;
    return everyone.filter((x) => x.id === final || x.replacedBy === final).sort((p, q) => p.attempt - q.attempt);
  };
  return (
    <main class="overview" style={chartHeight ? { '--chart-height': `${chartHeight}px` } : undefined}>
      <RunBar run={run} now={now} onPick={() => vscode.postMessage({ type: 'pickRun' })} onOpenScript={() => run.scriptPath && openFile(run.scriptPath)} />
      <Timeline key={run.id} run={run} now={now} agentId={agentId} stepId={stepId} onToggleAgent={toggleAgent} onCall={pickCall} />
      <div
        class="splitter"
        role="separator"
        aria-orientation="horizontal"
        onPointerDown={(e) => {
          const el = e.currentTarget;
          const top = el.parentElement!.querySelector('.timeline')!.getBoundingClientRect().top;
          const onMove = (ev: PointerEvent): void => setChartHeight(Math.max(140, Math.min(window.innerHeight - 180, ev.clientY - top)));
          const onUp = (): void => {
            el.removeEventListener('pointermove', onMove);
            el.removeEventListener('pointerup', onUp);
          };
          el.setPointerCapture(e.pointerId);
          el.addEventListener('pointermove', onMove);
          el.addEventListener('pointerup', onUp);
        }}
      />
      {agent
        ? <Inspector key={agent.id} agent={agent} attempts={attemptsOf(agent)} onAgent={pickAgent} trace={trace} now={now} stepId={stepId} load={load} openFile={openFile} onPick={setStepId} onClose={() => { setAgentId(null); setStepId(null); }} />
        : <RunPanel run={run} now={now} onCall={pickCall} openFile={openFile} />}
    </main>
  );
}

render(<App />, document.getElementById('app')!);
