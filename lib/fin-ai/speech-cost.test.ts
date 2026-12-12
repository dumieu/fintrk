import assert from "node:assert/strict";

import {
  SPEECH_PAUSE_MS,
  SPEECH_UI,
  appendSpoken,
  billSpeech,
  createSpeechPauseTracker,
  speechCostFromSeconds,
  speechCostFromTokens,
  trackSpeechPause,
} from "./speech-cost";

assert.equal(speechCostFromSeconds(15), 750);
assert.equal(speechCostFromSeconds(15.9), 750);
assert.equal(speechCostFromSeconds(0), 0);
assert.equal(speechCostFromTokens(100, 20), 225);

const fromTokens = billSpeech({ input_tokens: 100, output_tokens: 20 }, 15);
assert.equal(fromTokens.costMicroUsd, 225);
assert.equal(fromTokens.inputTokens, 100);

const fromSeconds = billSpeech({ type: "duration", seconds: 10 }, 15);
assert.equal(fromSeconds.costMicroUsd, speechCostFromSeconds(10));
assert.equal(fromSeconds.inputTokens, 0);

assert.equal(appendSpoken("", "  rent  ", 4000), "rent");
assert.equal(appendSpoken("Where is", "my money going", 4000), "Where is my money going");
assert.equal(appendSpoken("abcd", "ef", 4), "abcd");

assert.equal(SPEECH_PAUSE_MS, 2000);

function runPause(samples: Array<{ rms: number; at: number }>, startedAt = 0) {
  const tracker = createSpeechPauseTracker();
  let ended = false;
  for (const sample of samples) {
    ended = trackSpeechPause(tracker, sample.rms, sample.at, startedAt);
  }
  return ended;
}

const quiet = Array.from({ length: 200 }, (_, i) => ({ rms: 0.004, at: (i + 1) * 20 }));
assert.equal(runPause(quiet), false);

const voiceThenPause = [
  { rms: 0.004, at: 100 },
  ...Array.from({ length: 20 }, (_, i) => ({ rms: 0.08, at: 220 + i * 20 })),
  ...Array.from({ length: 100 }, (_, i) => ({ rms: 0.004, at: 620 + i * 20 })),
];
assert.equal(runPause(voiceThenPause), true);

const voiceThenShortQuiet = [
  { rms: 0.004, at: 100 },
  ...Array.from({ length: 20 }, (_, i) => ({ rms: 0.08, at: 220 + i * 20 })),
  ...Array.from({ length: 40 }, (_, i) => ({ rms: 0.004, at: 620 + i * 20 })),
];
assert.equal(runPause(voiceThenShortQuiet), false);

const copy = Object.values(SPEECH_UI).join("\n");
assert.doesNotMatch(copy, /\u2014/);
assert.doesNotMatch(copy, /\$|token|gpt-/i);

console.log("fin-ai/speech-cost: 15s cap, token price, append");
