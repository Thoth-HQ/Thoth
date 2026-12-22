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
    'storm review not 5xx': (r) => r.status < 500,
  });

  // Practice attempt collision group: 20 VUs hammer 10 fixed keys across bench011..bench020.
  const attUser = data.users[10 + slot];
  const attKey = `${STORM_TAG}-att-${slot}`;
  const attRes = http.post(
    `${BASE_URL}/api/practice/attempts`,
    JSON.stringify({
      target_kind: 'word',
      target_key: word.target_key,
      word_id: word.word_id,
      skill: 'article',
      exercise_type: 'choice',
      prompt_hash: `${STORM_TAG}-prompt-${slot}`,
      correct: true,
      hint_used: false,
      error_code: '',
      duration_ms: 750,
      sample_prompt: { lemma: word.lemma },
    }),
    {
      headers: {
        Authorization: `Bearer ${attUser.token}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': attKey,
      },
      tags: { route: 'storm_practice' },
    }
  );
  check(attRes, {
    'storm practice status is 200': (r) => r.status === 200,
    'storm practice not 5xx': (r) => r.status < 500,
  });
}

export function teardown() {
  const data = benchData[0];
  const word = data.learned_words[0];

  // Payload tampering check: replay all 10 committed practice keys with flipped `correct`.
  for (let slot = 0; slot < 10; slot++) {
    const attUser = data.users[10 + slot];
    const attKey = `${STORM_TAG}-att-${slot}`;
    const res = http.post(
      `${BASE_URL}/api/practice/attempts`,
      JSON.stringify({
        target_kind: 'word',
        target_key: word.target_key,
        word_id: word.word_id,
        skill: 'article',
        exercise_type: 'choice',
        prompt_hash: `${STORM_TAG}-prompt-${slot}`,
        correct: false,
        hint_used: false,
        error_code: 'wrong_article',
        duration_ms: 750,
        sample_prompt: { lemma: word.lemma },
      }),
      {
        headers: {
          Authorization: `Bearer ${attUser.token}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': attKey,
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
