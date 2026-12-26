import http from 'k6/http';
import { check } from 'k6';
import { SharedArray } from 'k6/data';
import { Counter } from 'k6/metrics';

const benchData = new SharedArray('bench_users', () => [JSON.parse(open('/data/users.json'))]);

const BASE_URL = __ENV.BASE_URL || 'http://thoth-caddy:80';
const STORM_TAG = __ENV.STORM_TAG || 'storm';

const tamper409 = new Counter('tamper_409_ok');
const tamperUnexpected = new Counter('tamper_unexpected');

export const options = {
  scenarios: {
    idempotency_storm: {
      executor: 'per-vu-iterations',
      vus: 20,
      iterations: 10,
      maxDuration: '30s',
    },
  },
};

export default function () {
  const data = benchData[0];
  const slot = (__VU - 1) % 10;
  const word = data.learned_words[0];

  // Review collision group: 20 VUs hammer 10 fixed keys across bench001..bench010.
  const revUser = data.users[slot];
  const revKey = `${STORM_TAG}-rev-${slot}`;
  const revRes = http.post(
    `${BASE_URL}/api/review/submit`,
    JSON.stringify({
      word_id: word.word_id,
      schedule_version: word.schedule_version,
      rating: 'again',
      duration_ms: 850,
    }),
    {
      headers: {
        Authorization: `Bearer ${revUser.token}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': revKey,
      },
      tags: { route: 'storm_review' },
    }
  );
  check(revRes, {
    'storm review status is 200': (r) => r.status === 200,
    'storm review advances once': (r) => r.status === 200 && r.json('schedule_version') === word.schedule_version + 1,
  });

  // Sprint finish collision group: 20 VUs hammer 10 fixed keys across bench011..bench020.
  const sprintUser = data.users[10 + slot];
  const sprintKey = `${STORM_TAG}-sprint-${slot}`;
  const sprintRes = http.post(
    `${BASE_URL}/api/practice/sprint/finish`,
    JSON.stringify({ total: 10, correct: 8, duration_ms: 750 }),
    {
      headers: {
        Authorization: `Bearer ${sprintUser.token}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': sprintKey,
      },
      tags: { route: 'storm_sprint' },
    }
  );
  check(sprintRes, {
    'storm sprint status is 200': (r) => r.status === 200,
    'storm sprint not 5xx': (r) => r.status < 500,
  });
}

export function teardown() {
  const data = benchData[0];

  // Payload tampering check: replay all 10 committed sprint keys with changed `correct`.
  for (let slot = 0; slot < 10; slot++) {
    const sprintUser = data.users[10 + slot];
    const sprintKey = `${STORM_TAG}-sprint-${slot}`;
    const res = http.post(
      `${BASE_URL}/api/practice/sprint/finish`,
      JSON.stringify({ total: 10, correct: 7, duration_ms: 750 }),
      {
        headers: {
          Authorization: `Bearer ${sprintUser.token}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': sprintKey,
        },
        tags: { route: 'storm_tamper' },
      }
    );
    if (res.status === 409) {
      tamper409.add(1);
    } else {
      tamperUnexpected.add(1, { status: String(res.status) });
    }
  }
}
