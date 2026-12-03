import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Mic,
  ShieldAlert,
  Sparkles,
  Volume2,
  VolumeX,
  Zap,
} from 'lucide-react';
import {
  formatWorkflowTimestamp,
  maskWorkflowStep,
  type SessionMetrics,
  type WorkflowStep,
} from '../utils/agentWorkflow';
import { maskTranscript, type PrivacySettings } from '../utils/privacyMask';
import type { LiveDialogueTurn, LiveSessionState } from '../utils/useGeminiLiveAgent';

interface AgentWorkflowTraceProps {
  engineMode: 'gemini_live' | 'offline';
  liveState: LiveSessionState;
  latencyMs: number | null;
  voiceReadback: boolean;
  privacy: PrivacySettings;
  steps: WorkflowStep[];
  metrics: SessionMetrics;
  dialogue: LiveDialogueTurn[];
}

function getStepBadgeStyle(kind: WorkflowStep['kind']): string {
  switch (kind) {
    case 'committed':
      return 'border-emerald-200 bg-emerald-50 text-emerald-800';
    case 'exception':
      return 'border-red-200 bg-red-50 text-red-700';
    case 'human_gate':
      return 'border-amber-200 bg-amber-50 text-amber-800';
    case 'interrupted':
      return 'border-amber-200 bg-amber-50 text-amber-900';
    case 'tool_call':
      return 'border-slate-200 bg-slate-100 text-slate-800';
    default:
      return 'border-slate-200 bg-white text-slate-700';
  }
}

function StepIcon({ kind }: { kind: WorkflowStep['kind'] }) {
  switch (kind) {
    case 'committed':
      return <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />;
    case 'exception':
      return <AlertTriangle className="h-3.5 w-3.5 shrink-0" />;
    case 'human_gate':
      return <ShieldAlert className="h-3.5 w-3.5 shrink-0" />;
    case 'interrupted':
      return <Zap className="h-3.5 w-3.5 shrink-0" />;
    case 'tool_call':
      return <Activity className="h-3.5 w-3.5 shrink-0" />;
    default:
      return <Mic className="h-3.5 w-3.5 shrink-0" />;
  }
}

export function AgentWorkflowTrace({
  engineMode,
  liveState,
  latencyMs,
  voiceReadback,
  privacy,
  steps,
  metrics,
  dialogue,
}: AgentWorkflowTraceProps) {
  const anyPrivacy = privacy.maskAmounts || privacy.hideCustomerDetails;
  const silentOutput = anyPrivacy || !voiceReadback;
  const visibleSteps = steps.slice(0, 6).map((s) => maskWorkflowStep(s, privacy));
  const visibleDialogue = dialogue.slice(-4);

  return (
    <div className="dd-card mt-5 p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-emerald-600" />
          <h3 className="dd-heading text-xs font-bold tracking-wider uppercase text-slate-700">
            Session Trace &amp; Safety Gates
          </h3>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <span
            className="inline-flex items-center gap-1 rounded-md border border-(--dd-border) bg-(--dd-bg) px-2 py-0.5 text-[11px] font-semibold text-slate-700 tabular-nums"
            data-testid="agent-latency-badge"
          >
            <Clock className="h-3 w-3 text-slate-500" />
            {latencyMs !== null
              ? `${latencyMs} ms`
              : engineMode === 'gemini_live'
                ? liveState === 'live' || liveState === 'speaking'
                  ? 'Live Ready'
                  : 'Sub-second Live'
                : 'Local <5 ms'}
          </span>

          <span
            className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-semibold ${
              silentOutput
                ? 'border-amber-200 bg-amber-50 text-amber-800'
                : 'border-emerald-200 bg-emerald-50 text-emerald-800'
            }`}
          >
            {silentOutput ? <VolumeX className="h-3 w-3" /> : <Volume2 className="h-3 w-3" />}
            {silentOutput ? 'Quiet Visual Out' : 'Spoken Readback'}
          </span>
        </div>
      </div>

      {/* Session Counters */}
      <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
        <div className="rounded-xl border border-(--dd-border) bg-emerald-50/50 px-2.5 py-2 text-center">
          <p className="text-[10px] font-semibold uppercase text-slate-500">Completed</p>
          <p className="text-base font-bold text-slate-900 tabular-nums" data-testid="metric-completed">
            {metrics.transactionsCompleted}
          </p>
        </div>
        <div className="rounded-xl border border-(--dd-border) bg-amber-50/50 px-2.5 py-2 text-center">
          <p className="text-[10px] font-semibold uppercase text-slate-500">Exceptions</p>
          <p className="text-base font-bold text-slate-900 tabular-nums" data-testid="metric-exceptions">
            {metrics.exceptionsCaught}
          </p>
        </div>
        <div className="rounded-xl border border-(--dd-border) bg-white px-2.5 py-2 text-center">
          <p className="text-[10px] font-semibold uppercase text-slate-500">Corrections</p>
          <p className="text-base font-bold text-slate-900 tabular-nums" data-testid="metric-interruptions">
            {metrics.interruptionsHandled}
          </p>
        </div>
        <div className="rounded-xl border border-(--dd-border) bg-(--dd-bg) px-2.5 py-2 text-center">
          <p className="text-[10px] font-semibold uppercase text-slate-500">Time Saved</p>
          <p className="text-base font-bold text-slate-900 tabular-nums" data-testid="metric-time-saved">
            {metrics.manualTimeSavedSec}s
          </p>
        </div>
      </div>

      {/* Live Dialogue Preview */}
      {visibleDialogue.length > 0 && (
        <div className="mt-3 space-y-1.5 rounded-xl border border-(--dd-border) bg-(--dd-bg)/60 p-3">
          <p className="text-[10px] font-semibold tracking-wider uppercase text-slate-500">
            Live Transcription Preview
          </p>
          {visibleDialogue.map((turn) => (
            <div key={turn.id} className="flex items-start gap-2 text-xs text-slate-800">
              <span className="mt-0.5 shrink-0 rounded bg-slate-900 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-white">
                {turn.role === 'user' ? 'You' : turn.role === 'agent' ? 'Agent' : 'Gate'}
              </span>
              <span className={turn.interrupted ? 'font-medium underline decoration-amber-500' : 'font-medium'}>
                {turn.role === 'system' ? turn.text : maskTranscript(turn.text, privacy)}
              </span>
            </div>
          ))}
        </div>
      )}

      {/* Action Steps */}
      <div className="mt-3 space-y-2" aria-label="Agent workflow actions">
        {visibleSteps.length === 0 ? (
          <p className="rounded-xl border border-dashed border-(--dd-border) bg-(--dd-bg)/60 px-3.5 py-2.5 text-xs text-slate-500">
            Speak or tap a phrase to view live tool execution, duplicate-name checks, and confirmation gates.
          </p>
        ) : (
          visibleSteps.map((step) => (
            <div
              key={step.id}
              className="flex items-start justify-between gap-3 rounded-xl border border-(--dd-border) bg-white px-3 py-2"
            >
              <div className="flex min-w-0 items-start gap-2">
                <span
                  className={`mt-0.5 inline-flex shrink-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-semibold uppercase ${getStepBadgeStyle(
                    step.kind,
                  )}`}
                >
                  <StepIcon kind={step.kind} />
                  {step.toolName ?? step.kind.replace('_', ' ')}
                </span>
                <div className="min-w-0">
                  <p className="truncate text-xs font-semibold text-slate-900">{step.title}</p>
                  <p className="text-[11px] text-slate-500">{step.detail}</p>
                </div>
              </div>
              <div className="shrink-0 text-right text-[10px] font-medium text-slate-400 tabular-nums">
                {step.latencyMs ? <span>{step.latencyMs} ms</span> : <span>{formatWorkflowTimestamp(step.timestamp)}</span>}
                {step.requiresHuman && (
                  <span className="mt-0.5 block rounded bg-amber-100 px-1 text-[9px] font-semibold text-amber-900">
                    CONFIRM
                  </span>
                )}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
