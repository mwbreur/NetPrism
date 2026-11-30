/* =============================================================================
 *  NON-OVERLAPPING, ABORTABLE, GENERATION-GUARDED TELEMETRY POLLER
 * ========================================================================== */

export class TelemetryPoller {
  constructor({ fetcher, onResult, intervalMs = 5000, timeoutMs = 4000 }) {
    this.fetcher = fetcher;
    this.onResult = onResult;
    this.intervalMs = intervalMs;
    this.timeoutMs = timeoutMs;
    this.generation = 0;
    this.inFlight = false;
    this.abortCtrl = null;
    this.timer = null;
  }

  start() {
    this.stop();
    this.generation++;
    const gen = this.generation;
    this.pollOnce(gen);
    this.timer = setInterval(() => this.pollOnce(gen), this.intervalMs);
  }

  stop() {
    this.generation++;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.abortCtrl) {
      this.abortCtrl.abort();
      this.abortCtrl = null;
    }
    this.inFlight = false;
  }

  async pollOnce(expectedGen = this.generation) {
    if (this.inFlight || expectedGen !== this.generation) return;
    this.inFlight = true;
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;
    const t = setTimeout(() => ctrl.abort(), this.timeoutMs);
    let data = null;
    try {
      data = await this.fetcher(ctrl.signal);
    } catch {
      data = null;
    } finally {
      clearTimeout(t);
      if (this.abortCtrl === ctrl) this.abortCtrl = null;
      if (expectedGen === this.generation) this.inFlight = false;
    }
    // Drop late responses belonging to an older topology/configuration generation
    if (expectedGen !== this.generation) return;
    this.onResult?.(data);
  }
}
