type ForegroundPreemptor = () => void;
type ExternalBusyCheck = () => boolean;

let activeWorkCount = 0;
const preemptors = new Set<ForegroundPreemptor>();
const externalBusyChecks = new Set<ExternalBusyCheck>();

export function beginForegroundLlmWork(): () => void {
  activeWorkCount += 1;
  triggerForegroundPreempt();

  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeWorkCount = Math.max(0, activeWorkCount - 1);
  };
}

export function triggerForegroundPreempt(): void {
  for (const preempt of preemptors) preempt();
}

export function registerExternalForegroundBusyCheck(check: ExternalBusyCheck): () => void {
  externalBusyChecks.add(check);
  return () => externalBusyChecks.delete(check);
}

export function isForegroundLlmBusy(): boolean {
  if (activeWorkCount > 0) return true;
  for (const check of externalBusyChecks) {
    try {
      if (check()) return true;
    } catch {
      // Ignore failing external probes
    }
  }
  return false;
}

export function registerForegroundLlmPreemptor(preempt: ForegroundPreemptor): () => void {
  preemptors.add(preempt);
  return () => preemptors.delete(preempt);
}

export function resetForegroundLlmActivityForTests(): void {
  activeWorkCount = 0;
  preemptors.clear();
  externalBusyChecks.clear();
}
