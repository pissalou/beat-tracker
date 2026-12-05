import { transcribe } from "./rhythm-transcribe.js";

/**
 * Tap-tempo tracker: turns tap timestamps into tempo, phase and jitter.
 *
 * Pure logic with no DOM, audio or timers, so it can be unit tested on its own.
 * All times are milliseconds on one monotonic clock, such as performance.now()
 * or Event.timeStamp.
 */

export const DEFAULTS = Object.freeze({
  window: 4,          // taps retained in the moving window
  resetMs: 2000,      // a gap longer than this starts a new count
  minIntervalMs: 100, // taps closer than this are ignored (switch bounce, double triggers)
});

const IGNORED = Object.freeze({ ignored: true });

export class TapReading {
  constructor(values) {
    Object.assign(this, { ignored: false, ...values });
    Object.freeze(this);
  }

  toString() {
    const bpm = this.bpm == null ? "unavailable" : `${this.bpm} BPM`;
    const ratios = this.taps.map(tap => `${tap.numerator}/${this.denominator}`).join(", ");
    return `${bpm}; taps: ${ratios}`;
  }
}

/** @param {Partial<typeof DEFAULTS>} [options] */
export function createTapTracker(options = {}) {
  const opts = Object.freeze({ ...DEFAULTS, ...options });
  if (!Number.isInteger(opts.window) || opts.window < 1) throw new RangeError("window must be an integer ≥ 1");
  if (!(opts.resetMs > 0)) throw new RangeError("resetMs must be > 0");
  if (!(opts.minIntervalMs >= 0)) throw new RangeError("minIntervalMs must be ≥ 0");

  let taps = [];
  let denominator = 1;
  let seq = 0;

  function reset() {
    taps = [];
    seq = 0;
    denominator = 1;
  }

  /** @param {number} timeMs from a monotonic clock, such as performance.now() or Event.timeStamp */
  function tap(timeMs) {
    if (!Number.isFinite(timeMs)) throw new TypeError("tap time must be a finite number of milliseconds");

    let last = taps[taps.length - 1];
    let restart = null;

    if (last && timeMs - last.t < opts.minIntervalMs) return IGNORED;  // also rejects time going backwards
    if (last && timeMs - last.t > opts.resetMs) {
      reset();
      last = undefined;
      restart = "pause";
    }

    let transcription = null;
    if (!last) {
      restart ??= "first"; // first tap of a new count
    } else {
      const previousDuration = timeMs - last.t;
      last.d = previousDuration; // update the last tap
      if (seq >= 2) {
        transcription = transcribe([...taps.map(tap => tap.t), timeMs]);
        denominator = transcription.subdivision;
        console.log(`${[...taps.map(tap => tap.t), timeMs].map(t => `${Math.round(1000 * (t - taps[0].t)) / 1000}`).join(', ')} transcribed to ${transcription.durations} @ ${transcription.bpm} BPM`);
      }
    }

    taps.push({ t: timeMs, numerator: 1, d: null, seq: seq++ });
    if (taps.length > opts.window) taps.shift();

    const bpm = last ? transcription?.bpm ?? 60000 / (timeMs - last.t) : null;
    const periodMs = bpm == null ? null : 60000 / bpm;
    let jitter = null;
    let gridOriginMs = taps[taps.length - 1].t;
    if (periodMs !== null) {
      const first = taps[0];
      gridOriginMs = taps.reduce(
        (sum, tap) => sum + tap.t - (tap.seq - first.seq) * periodMs,
        0
      ) / taps.length;
      if (taps.length >= 3) {
        jitter = 0; // TODO: compute RMS deviation of taps from the grid, normalized to the period
      }
    }

    return new TapReading({
      bpm,
      periodMs,
      jitter,
      restart,
      taps: taps.map(tap => ({ ...tap })), // shallow copy
      denominator,
      beatNumber: taps[0].seq,
      gridOriginMs,
    });
  }

  return { // functions 
    tap,
    reset,
    /** True when taps exist and none has arrived for more than resetMs. */
    isIdle: nowMs => taps.length > 0 && nowMs - taps[taps.length - 1].t > opts.resetMs,
    get options() { return opts; },
  };
}

/** Time of beat `seq` on the reading's grid, or null before two taps. */
export function beatTimeMs(reading, seq) {
  if (reading.periodMs == null) return null;
  return reading.gridOriginMs + (seq - reading.beatNumber) * reading.periodMs;
}


// TODO Move to utility module

/** First beat strictly after `afterMs`, as {seq, timeMs}, or null before two taps. */
export function nextBeat(reading, afterMs) {
  if (reading.periodMs == null) return null;
  let seq = Math.floor((afterMs - reading.gridOriginMs) / reading.periodMs) + reading.beatNumber + 1;
  if (beatTimeMs(reading, seq - 1) > afterMs) seq--;   // guard against floating-point edge cases
  return { seq, timeMs: beatTimeMs(reading, seq) };
}

/** Position of a beat within the bar; 0 is the downbeat. Works for negative seq. */
export const beatInBar = (seq, beatsPerBar) => ((seq % beatsPerBar) + beatsPerBar) % beatsPerBar;

/** Classify jitter: "none" when unmeasured, else steady / loose / unsteady. */
export function jitterLevel(jitter, { steady = 0.05, loose = 0.10 } = {}) {
  if (jitter == null || Number.isNaN(jitter)) return "none";
  return jitter <= steady ? "steady" : jitter <= loose ? "loose" : "unsteady";
}
