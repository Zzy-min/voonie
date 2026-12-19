import http from 'k6/http';
import { check, sleep } from 'k6';
import exec from 'k6/execution';
import { Counter, Trend, Rate } from 'k6/metrics';

// Voling isolated load test. Runs ONLY against an isolated instance started
// by backend/load/run_isolated.py (mock providers, throwaway database).
// Never point BASE_URL at production.
//
// Capacity model at scale=1 (500 VU, ~2.5 s think time):
//   ~200 RPS reads, ~100 voice submissions/min, ~20 comic creations/min.
//
// Environment:
//   BASE_URL          target (default http://127.0.0.1:8011)
//   K6_SCENARIO       staged | spike           (default staged)
//   K6_SCALE          VU multiplier            (default 1; 0.1 for smoke)
//   K6_STAGE_DURATION per-stage duration       (default 2m; 20s for smoke)
//   K6_SLEEP          think time seconds       (default 2.5)
//   K6_VOICE_PCT      % of iterations submitting voice (default 1)
//   K6_VOICE_SYNC_PCT % of voice submissions using the sync 201 path
//                     (default 50; rest use Prefer: respond-async → 202)
//   K6_COMIC_PCT      % of iterations creating a comic  (default 0.2)
//   K6_POLL_PCT       % of iterations polling a job      (default 2)
//   K6_USERS          users created in setup   (default ceil(500*scale))

const baseUrl = __ENV.BASE_URL || 'http://127.0.0.1:8011';
const scenario = __ENV.K6_SCENARIO || 'staged';
const scale = parseFloat(__ENV.K6_SCALE || '1');
const stageDuration = __ENV.K6_STAGE_DURATION || '2m';
const sleepSeconds = parseFloat(__ENV.K6_SLEEP || '2.5');
const voicePct = parseFloat(__ENV.K6_VOICE_PCT || (scenario === 'spike' ? '10' : '1'));
const voiceSyncPct = parseFloat(__ENV.K6_VOICE_SYNC_PCT || '50');
const comicPct = parseFloat(__ENV.K6_COMIC_PCT || '0.2');
const pollPct = parseFloat(__ENV.K6_POLL_PCT || '2');
const userCount = parseInt(__ENV.K6_USERS || String(Math.max(10, Math.ceil(500 * scale))));

const gracefulBusy = new Counter('graceful_busy_503');
const unexpectedFailure = new Counter('unexpected_failure');
const unexpectedRate = new Rate('unexpected_failure_rate');
const readDuration = new Trend('read_duration_ms', true);
const voiceFailed = new Rate('voice_result_failed');
const voiceDuration = new Trend('voice_submit_duration_ms', true);

function stagedOptions() {
  const stage = (target) => ({ duration: stageDuration, target: Math.round(target * scale) });
  return {
    scenarios: {
      staged_steady: {
        executor: 'ramping-vus',
        startVUs: 0,
        stages: [stage(100), stage(200), stage(300), stage(500), { duration: '30s', target: 0 }],
        gracefulRampDown: '70s', gracefulStop: '70s',
      },
    },
    thresholds: {
      voice_result_failed: ['rate==0'],
      unexpected_failure_rate: ['rate<0.01'],
      read_duration_ms: ['p(95)<1500', 'p(99)<3000'],
      graceful_busy_503: ['count<100000'],
    },
  };
}

function spikeOptions() {
  const peak = Math.round(1000 * scale);
  return {
    scenarios: {
      spike_surge: {
        executor: 'ramping-vus',
        startVUs: 0,
        stages: [
          { duration: '10s', target: peak },
          { duration: '30s', target: peak },
          { duration: '30s', target: 0 },
        ],
        gracefulRampDown: '70s', gracefulStop: '70s',
      },
    },
    thresholds: {
      voice_result_failed: ['rate==0'],
      unexpected_failure_rate: ['rate<0.05'],
      read_duration_ms: ['p(95)<5000'],
    },
  };
}

export const options = scenario === 'spike' ? spikeOptions() : stagedOptions();

const runId = `${Date.now()}-${Math.random().toString(16).slice(2)}`;

// Minimal valid 0.25 s 8 kHz 16-bit mono WAV (RIFF/WAVE accepted by the API).
function wavBytes() {
  const samples = 2000;
  const dataLen = samples * 2;
  const buffer = new ArrayBuffer(44 + dataLen);
  const view = new DataView(buffer);
  const writeAscii = (offset, text) => {
    for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i));
  };
  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataLen, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 8000, true);
  view.setUint32(28, 16000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, 'data');
  view.setUint32(40, dataLen, true);
  return buffer;
}

const WAV = wavBytes();

export function setup() {
  const users = [];
  for (let start = 0; start < userCount; start += 50) {
    const requests = [];
    for (let index = start; index < Math.min(start + 50, userCount); index += 1) {
      requests.push(['POST', `${baseUrl}/api/v1/auth/device`, JSON.stringify({
        device_id: `k6-${runId}-${index}`,
        app_version: 'load-test',
      }), { headers: { 'Content-Type': 'application/json' } }]);
    }
    const responses = http.batch(requests);
    for (const response of responses) {
      if (response.status !== 200 && response.status !== 201) {
        throw new Error(`setup login failed: ${response.status} ${response.body}`);
      }
      users.push(response.json('access_token'));
    }
  }
  // One text entry per user so comic creation has a ready entry.
  const entries = [];
  for (let start = 0; start < users.length; start += 50) {
    const requests = [];
    for (let index = start; index < Math.min(start + 50, users.length); index += 1) {
      const localId = `k6-setup-${runId}-${index}`;
      requests.push(['POST', `${baseUrl}/api/v1/entries/text`, JSON.stringify({
        local_id: localId,
        text: '压测日记：今天天气很好，出门散步了一圈。',
        entry_date: '2026-12-19T11:00:00+08:00',
        timezone: 'Asia/Shanghai',
      }), { headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${users[index]}`,
        'Idempotency-Key': localId,
      } }]);
    }
    const responses = http.batch(requests);
    for (const response of responses) {
      if (response.status !== 201 || !jsonBody(response).id) throw new Error('entry setup failed');
      entries.push(response.json('id'));
    }
  }
  // Seed poll targets: one comic job for the first few users. setupData is
  // deep-copied per VU, so jobs created during the test are only visible to
  // the creating VU; without this seed most VUs would never poll anything
  // (comicPct is ~0.2%) and the thumbnail path would never run. The seed
  // list is read-only shared; the admission cap (2+12) is respected by
  // keeping the seed small.
  const jobs = [];
  const seedCount = Math.min(users.length, 10);
  for (let index = 0; index < seedCount; index += 1) {
    if (!entries[index]) {
      continue;
    }
    const localId = `k6-seed-${runId}-${index}`;
    const response = http.post(
      `${baseUrl}/api/v1/entries/${entries[index]}/comic-jobs`,
      JSON.stringify({}),
      { headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${users[index]}`,
        'Idempotency-Key': localId,
      } },
    );
    if (response.status !== 202 || !jsonBody(response).job_id) throw new Error('job setup failed');
    if (response.status === 202) {
      jobs.push({ token: users[index], jobId: response.json('job_id') });
    }
  }
  return { users, entries, jobs };
}

function jsonBody(response) {
  try { return response.json() || {}; } catch (_) { return {}; }
}

function classify(response, durationTrend) {
  if (response.status === 503 && /^[1-9][0-9]*$/.test(response.headers['Retry-After'])
      && ['asr_busy', 'decode_busy', 'comic_busy', 'image_busy', 'provider_busy']
        .includes((jsonBody(response).error || {}).code)) {
    gracefulBusy.add(1);
    unexpectedRate.add(false);
    return 'busy';
  }
  if (response.status >= 300 || response.status < 200) {
    unexpectedFailure.add(1);
    unexpectedRate.add(true);
    return 'failed';
  }
  unexpectedRate.add(false);
  if (durationTrend && response.timings) {
    durationTrend.add(response.timings.duration);
  }
  return 'ok';
}

function doRead(headers) {
  const selector = Math.floor(Math.random() * 4);
  let response;
  if (selector === 0) {
    response = http.get(`${baseUrl}/api/v1/entries?limit=20`, { headers });
  } else if (selector === 1) {
    response = http.get(`${baseUrl}/api/v1/diaries`, { headers });
  } else if (selector === 2) {
    response = http.get(`${baseUrl}/api/v1/auth/me`, { headers });
  } else {
    response = http.get(`${baseUrl}/api/v1/daily-diaries/2026-12-19`, { headers });
  }
  classify(response, readDuration);
  return response;
}

function doVoice(headers, vuId, iteration) {
  const localId = `k6-voice-${runId}-${vuId}-${iteration}`;
  // Mix the sync short-voice path (201 after ASR completes, holds a gate
  // slot for the whole upstream latency) with the async long-voice path
  // (202 immediately). Without the mix only the 202 path would ever run.
  const sync = Math.random() * 100 < voiceSyncPct;
  const voiceHeaders = {
    Authorization: headers.Authorization,
    'Idempotency-Key': localId,
  };
  if (!sync) {
    voiceHeaders.Prefer = 'respond-async';
  }
  const response = http.post(`${baseUrl}/api/v1/entries/voice`, {
    audio_file: http.file(WAV, 'voice.wav', 'audio/wav'),
    local_id: localId,
    entry_date: '2026-12-19T11:00:00+08:00',
    timezone: 'Asia/Shanghai',
  }, { headers: voiceHeaders });
  const outcome = classify(response, voiceDuration);
  if (outcome === 'busy') return;
  let entry = jsonBody(response);
  const id = entry.id;
  const deadline = Date.now() + 60000;
  if (response.status === 202 && id) {
    while (entry.status === 'processing' && Date.now() < deadline) {
      sleep(1);
      const poll = http.get(baseUrl + '/api/v1/entries/' + encodeURIComponent(id),
        { headers, timeout: '5s', tags: { name: 'voice_result' } });
      if (classify(poll, null) !== 'ok' || poll.status !== 200) {
        entry = {};
        break;
      }
      entry = jsonBody(poll);
    }
  }
  const ok = check(entry, {
    'voice reaches readable draft': (e) => [201, 202].includes(response.status)
      && !!id && e.id === id && e.status === 'draft'
      && typeof e.redacted_text === 'string' && e.redacted_text.trim().length > 0,
  });
  voiceFailed.add(!ok);
}

function doComic(headers, entryId, vuId, iteration) {
  if (!entryId) {
    doRead(headers);
    return;
  }
  const localId = `k6-comic-${runId}-${vuId}-${iteration}`;
  const response = http.post(
    `${baseUrl}/api/v1/entries/${entryId}/comic-jobs`,
    JSON.stringify({}),
    { headers: {
      'Content-Type': 'application/json',
      Authorization: headers.Authorization,
      'Idempotency-Key': localId,
    } },
  );
  const outcome = classify(response, null);
  if (outcome === 'ok' && response.status === 202) {
    const jobId = response.json('job_id');
    if (jobId) {
      // Store the RAW token (no "Bearer " prefix); doPoll adds it back.
      // Record for later polling iterations.
      data.jobs.push({ token: headers.Authorization.replace(/^Bearer\s+/i, ''), jobId });
    }
  }
}

function doPoll(headers) {
  if (!data.jobs.length) {
    doRead(headers);
    return;
  }
  const job = data.jobs[Math.floor(Math.random() * data.jobs.length)];
  // job.token is the raw access token; build the header value here.
  const auth = { Authorization: `Bearer ${job.token}` };
  const response = http.get(`${baseUrl}/api/v1/jobs/${job.jobId}`, {
    headers: auth,
  });
  classify(response, readDuration);
  // Opportunistic thumbnail read from completed job results.
  if (response.status === 200 && typeof response.body === 'string') {
    const match = response.body.match(/\/media\/([A-Za-z0-9_.\-]+\.(?:png|jpg|jpeg))/);
    if (match) {
      const thumb = http.get(`${baseUrl}/media/${match[1]}?thumbnail=true`, {
        headers: auth,
      });
      classify(thumb, readDuration);
    }
  }
}

let data;

export default function (setupData) {
  data = setupData;
  if (!data.jobs) {
    data.jobs = [];
  } else {
    // Copy the setup seed so VU-local appends do not mutate shared state.
    data.jobs = data.jobs.slice();
  }
  const vuId = exec.vu.idInTest;
  const iteration = exec.scenario.iterationInTest;
  const index = vuId % data.users.length;
  const headers = { Authorization: `Bearer ${data.users[index]}` };
  const roll = Math.random() * 100;
  if (roll < voicePct) {
    doVoice(headers, vuId, iteration);
  } else if (roll < voicePct + comicPct) {
    doComic(headers, data.entries[index], vuId, iteration);
  } else if (roll < voicePct + comicPct + pollPct) {
    doPoll(headers);
  } else {
    doRead(headers);
  }
  sleep(sleepSeconds);
}
