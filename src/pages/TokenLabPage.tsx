import { useState } from 'react';
import axios from 'axios';
import http, { errorOf } from '@/lib/api/client';
import { reissue } from '@/features/auth/api';
import { decodeClaims, secondsUntilExpiry } from '@/lib/jwt';
import { useAuthStore } from '@/stores/authStore';
import { Button, ErrorBox, Field, Input, Panel, Select } from '@/components/ui';

/**
 * 토큰 실험 — A001·A002·A003 의 경계를 눈으로 본다 (api-contract.md §8.5).
 *
 * 경계는 RFC 6750 의 b64token 문법이다: 헤더가 없거나 문법을 위반하면 A001(애초에 bearer
 * 자격증명이 아니다), 문법은 맞고 해석에 실패하면 A002, exp 가 지났으면 A003.
 *
 * **여기서 만들 수 없는 것도 있다.** 만료 토큰과 claim 계약 위반 토큰은 개인키로 서명해야
 * 만들어지고, 개인키는 이 저장소에 없다(있어서도 안 된다). 그래서 "만료 + 계약 위반이 겹칠 때
 * member 는 A002, auth·board 는 A003" 이라는 D-05 실측은 이 화면으로 재현되지 않는다 —
 * 그 측정은 서버 쪽에서 서명한 토큰으로 했다.
 */
const PRESETS: Array<{ label: string; value: string | null; expect: string }> = [
  { label: '헤더 없음', value: null, expect: 'A001 — 제시된 자격증명이 없다' },
  { label: 'Bearer (값 없음)', value: '', expect: 'A001 — 같은 이유' },
  { label: 'Basic abc', value: 'RAW:Basic abc', expect: 'A001 — 다른 스킴' },
  { label: 'Bearer not!a!token', value: 'not!a!token', expect: 'A001 — b64token 문법 위반' },
  { label: 'Bearer abc.def.ghi', value: 'abc.def.ghi', expect: 'A002 — 제시됐고 해석에 실패했다' },
];

const TARGETS = [
  { label: 'auth — GET /api/v1/accounts/me', path: '/api/v1/accounts/me' },
  { label: 'member — GET /api/v1/members/me', path: '/api/v1/members/me' },
  { label: 'board — GET /api/v1/posts/me', path: '/api/v1/posts/me' },
];

/**
 * 직전 Refresh Token 의 재사용 유예(초) — 회전으로 밀려난 토큰을 회전부터 이 시간 안에 다시 보내면 200 이고, 그 밖이면 401 A002 다
 * (sp-docs/api-contract.md §2.1 의 「회전 뒤 10초의 유예」, 판정 규칙은 requirements/member.md §6.3). 화면은 이 값을 서버에서 받지
 * 않는다 — 정본의 값이 바뀌면 여기를 고친다. 둘째 버튼의 판정(`judge`)과 이 화면의 문구가 이 값을 쓴다.
 */
const REUSE_GRACE_SECONDS = 10;

/** 첫 버튼이 성공한 회전 — 그 재발급을 보내기 전과 받은 뒤의 시각(`performance.now()`)과 그 회전이 준 Refresh Token. */
interface Rotation {
  sentAt: number;
  receivedAt: number;
  refreshToken: string;
}

/** 둘째 버튼이 판정하는 답 — 토큰을 받은 200 과, 상태가 401 이면서 코드가 A002 인 실패다. */
type Answer = '200' | 'A002';

const answerText = (answer: Answer) => (answer === '200' ? '200' : '401 A002');

/** 간격을 ms 로, 소수 한 자리까지 적는다. 판정은 반올림하지 않은 값으로 한다. */
const ms = (value: number) => `${Math.round(value * 10) / 10}ms`;

/**
 * 둘째 버튼의 판정 — 밀려난 토큰의 재발급이 받은 답을, 회전부터 지난 시간에 따라 정본이 정한 답과 견준다(requirements/member.md §6.3 의 표).
 *
 * 화면은 서버의 회전 시각을 모르고 브라우저와 서버의 시계는 어긋난다. 그래서 두 재발급을 각각 보내기 전과 받은 뒤에 이 탭의 단조 시계
 * (`performance.now()` — 벽시계는 조정되면 잰 간격이 틀린다)로 재고, 서버가 잰 경과를 **아래 끝**(첫 재발급을 받은 때부터 둘째를 보낸
 * 때까지)과 **위 끝**(첫 재발급을 보낸 때부터 둘째를 받은 때까지) 사이로 묶는다 — 서버의 회전은 첫 재발급의 두 시각 사이에, 판정은 둘째의
 * 두 시각 사이에 있다. 간격끼리만 견주므로 두 시계의 어긋남은 지워진다.
 *
 * - 위 끝이 유예 이하면 200, 아래 끝이 유예를 넘으면 401 A002 를 기대한다. 그 사이는 경계라 두 답 모두 정본과 맞는다. 유예 정각은 유예
 *   쪽이다 — 판정 시각이 회전 시각 + 유예 이하면 유예다(같은 표). 그래서 위 끝이 정각이면 200 이고, 아래 끝이 정각이면 경계다 — 서버가 잰
 *   경과가 정각일 수 있다. 지난 시간은 회전부터 잰다 — 유예 응답은 창을 밀지 않는다(같은 절)
 * - 누를 때 스토어의 Refresh Token 이 그 회전이 준 값이 아니면(`moved` — 비었어도) 지난 시간과 상관없이 401 A002 를 기대한다. 직전 토큰은
 *   하나뿐이고, 같은 계정의 로그인은 직전 토큰을 비우며, 행이 없으면 유예도 없다(같은 절). 다른 계정의 세션이 들어선 것은 이 까닭에 들지
 *   않는다 — 계정마다 행이 하나라 회전한 행은 그대로이고 유예 안이면 200 이지만(§6.4), 화면은 회전한 행이 그대로인지 보지 못한다. 그런
 *   경우는 패널의 안내가 적는다
 *
 * 결과에는 받은 답, 아래 끝과 위 끝의 값, 기대한 답을 함께 적는다.
 */
function judge(rotation: Rotation, moved: boolean, sentAt: number, receivedAt: number, answer: Answer) {
  const grace = REUSE_GRACE_SECONDS * 1000;
  const lower = sentAt - rotation.receivedAt;
  const upper = receivedAt - rotation.sentAt;
  let expected: Answer | 'either';
  let why: string;
  if (moved) {
    expected = 'A002';
    why = '회전 뒤 이 탭의 Refresh Token 이 그 회전이 준 값이 아니다';
  } else if (upper <= grace) {
    expected = '200';
    why = `유예 안 — 위 끝이 ${REUSE_GRACE_SECONDS}초 이하`;
  } else if (lower > grace) {
    expected = 'A002';
    why = `유예 밖 — 아래 끝이 ${REUSE_GRACE_SECONDS}초를 넘는다`;
  } else {
    expected = 'either';
    why = `경계 — 아래 끝은 ${REUSE_GRACE_SECONDS}초 이하이고 위 끝은 넘는다`;
  }
  const expectedText = expected === 'either' ? '200 이나 401 A002' : answerText(expected);
  return {
    normal: expected === 'either' || expected === answer,
    text: `답 ${answerText(answer)} · 아래 끝 ${ms(lower)} · 위 끝 ${ms(upper)} · 기대 ${expectedText}(${why})`,
  };
}

export function TokenLabPage() {
  const accessToken = useAuthStore((s) => s.accessToken);
  const refreshToken = useAuthStore((s) => s.refreshToken);
  const setReissuedTokens = useAuthStore((s) => s.setReissuedTokens);
  const [target, setTarget] = useState(TARGETS[0].path);
  // 회전으로 밀려난 직전 Refresh Token. 스토어는 새 것으로 덮이므로 여기 따로 둔다.
  const [usedRefreshToken, setUsedRefreshToken] = useState<string | null>(null);
  // 그 회전의 두 시각과 그 회전이 준 Refresh Token — 둘째 버튼의 판정(`judge`)이 쓴다. 첫 버튼이 실패하면 비우고, 비면 둘째 버튼은 눌리지 않는다.
  const [rotation, setRotation] = useState<Rotation | null>(null);
  const [raw, setRaw] = useState('');
  const [result, setResult] = useState<string | null>(null);
  // 기대한 답인지 기대와 다른 답인지. 뒤쪽을 초록으로 칠하면 문장과 색이 어긋난다.
  const [resultKind, setResultKind] = useState<'ok' | 'unexpected'>('ok');
  const [error, setError] = useState<unknown>(null);

  const claims = decodeClaims(accessToken);
  const expiresIn = secondsUntilExpiry(claims);

  const fire = async (header: string | null) => {
    setResult(null);
    setResultKind('ok');
    setError(null);
    try {
      // null = 헤더를 지운다. 인터셉터가 Authorization 을 이미 들고 있으면 덮어쓰지 않는다.
      const value =
        header === null
          ? null
          : header.startsWith('RAW:')
            ? header.slice(4)
            : `Bearer ${header}`;
      const res = await http.get(target, {
        headers: { Authorization: value as unknown as string },
      });
      setResult(`${res.status} — 통과했다`);
    } catch (e) {
      setError(e);
    }
  };

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-bold text-default">토큰 실험</h1>

      <Panel title="현재 토큰">
        {claims ? (
          <dl className="space-y-1.5 font-mono text-xs">
            <div className="flex gap-2">
              <dt className="w-16 text-muted">sub</dt>
              <dd className="text-default">{claims.sub}</dd>
            </div>
            <div className="flex gap-2">
              <dt className="w-16 text-muted">role</dt>
              <dd className="text-default">{claims.role}</dd>
            </div>
            <div className="flex gap-2">
              <dt className="w-16 text-muted">iss</dt>
              <dd className="text-default">{claims.iss}</dd>
            </div>
            <div className="flex gap-2">
              <dt className="w-16 text-muted">exp</dt>
              <dd className={expiresIn !== null && expiresIn < 0 ? 'text-danger-600' : 'text-default'}>
                {expiresIn}s 남음
              </dd>
            </div>
          </dl>
        ) : (
          <p className="text-sm text-faint">토큰이 없다. 로그인하면 claim 이 여기 보인다.</p>
        )}
        <p className="mt-2 text-xs text-faint">
          서명을 검증하지 않고 payload 만 읽어 보여준다 — 판정은 전부 서버가 한다.
        </p>
      </Panel>

      <Panel title="수동 재발급 — 회전 확인">
        <p className="text-xs text-muted">
          Refresh Token 은 재발급 때 회전 발급된다(api-contract.md §2.1, security.md §1).
          그래서 응답의 refreshToken 까지 함께 저장해야 하고, accessToken 만 받으면 {REUSE_GRACE_SECONDS}초
          유예 밖에서는 두 번째 갱신부터 막힌다.
        </p>
        <p className="mt-2 text-xs text-muted">
          <b>버튼을 두 번 누르는 것으로는 회전이 보이지 않는다</b> — 두 번째 누름은 이미 갱신된
          새 토큰을 보내므로 둘 다 성공한다. 회전을 보려면 <b>밀려난 토큰을 다시 보내야</b> 하고, 그
          거부는 회전부터 {REUSE_GRACE_SECONDS}초가 지나야 보인다. 재발급 거부는 만료만 A003 이고
          나머지는 전부 A002 다(§8.5) — {REUSE_GRACE_SECONDS}초 유예 밖에서는 쓰인 토큰도 그쪽이다.
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button
            variant="primary"
            disabled={!refreshToken}
            onClick={() =>
              void (async () => {
                setResult(null);
                setError(null);
                if (!refreshToken) return;
                const sent = refreshToken;
                try {
                  const sentAt = performance.now();
                  const next = await reissue(sent);
                  // 회전의 두 시각과 그 회전이 준 Refresh Token 을 둘째 버튼의 판정에 넘긴다 — 서버의 회전은 두 시각 사이에 있다(judge).
                  setRotation({ sentAt, receivedAt: performance.now(), refreshToken: next.refreshToken });
                  // 같은 세션이 이어지는 것이다 — 세션을 바꾸지 않는다. 그 사이 토큰이 바뀌었으면 저장하지 않는다. 가르는 것은 Refresh Token 의
                  // 문자열이다 — 다시 로그인했어도 보낸 값과 같으면 저장한다.
                  const unchanged = useAuthStore.getState().refreshToken === sent;
                  if (unchanged) setReissuedTokens(next);
                  setUsedRefreshToken(sent);
                  const rotated = next.refreshToken !== sent;
                  setResultKind(rotated ? 'ok' : 'unexpected');
                  setResult(
                    (rotated
                      ? `재발급 성공 — refreshToken 이 회전했다. accessTokenExpiresIn ${next.accessTokenExpiresIn}s`
                      : '재발급 성공 — 그런데 refreshToken 이 그대로다 (회전이 안 됐다)') +
                      (unchanged ? '' : ' — 그 사이 토큰이 바뀌어 저장하지 않았다'),
                  );
                } catch (e) {
                  // 회전 정보를 비운다 — 실패한 재발급도 서버에서는 회전했을 수 있어(응답만 잃었을 수 있다 — requirements/member.md §6.3
                  // 의 머리) 앞 회전의 정보로는 판정하지 못한다. 다시 회전할 때까지 둘째 버튼은 눌리지 않는다 — 첫 버튼을 누르기 전과 같다.
                  setRotation(null);
                  setError(e);
                }
              })()
            }
          >
            POST /api/v1/auth/reissue — 현재 토큰
          </Button>
          <Button
            disabled={!usedRefreshToken || !rotation}
            onClick={() =>
              void (async () => {
                setResult(null);
                setError(null);
                if (!usedRefreshToken || !rotation) return;
                // 판정은 누를 때의 스토어를 본다 — 그 회전이 준 값이 아니면(비었어도) 401 A002 를 기대한다(judge).
                const moved = useAuthStore.getState().refreshToken !== rotation.refreshToken;
                const sentAt = performance.now();
                let answer: Answer;
                try {
                  // 받은 토큰은 저장하지 않는다 — 판정만 한다.
                  await reissue(usedRefreshToken);
                  answer = '200';
                } catch (e) {
                  // 판정하는 거부는 상태가 401 이면서 코드가 A002 인 것뿐이다. 그 밖의 실패(다른 코드의 401, 다른 상태의 A002, 500, 응답
                  // 없음)는 판정하지 않고 오류 상자로 보인다 — 정본이 직전 토큰의 재발급에 정한 답은 200 과 A002 다(직전 토큰은 만료를 보지
                  // 않는다 — requirements/member.md §6.0).
                  if (!(axios.isAxiosError(e) && e.response?.status === 401 && errorOf(e)?.code === 'A002')) {
                    setError(e);
                    return;
                  }
                  answer = 'A002';
                }
                const receivedAt = performance.now();
                const { normal, text } = judge(rotation, moved, sentAt, receivedAt, answer);
                // 판정한 A002 는 결과 자리에만 적는다 — 정상으로 칠한 답을 오류 상자에도 그리면 문장과 색이 어긋난다.
                setResultKind(normal ? 'ok' : 'unexpected');
                setResult(text);
              })()
            }
          >
            밀려난 토큰 재사용 — 유예 안이면 200, {REUSE_GRACE_SECONDS}초 뒤면 401 A002
          </Button>
        </div>
        <p className="mt-2 font-mono text-xs text-faint">
          {refreshToken ? `현재 …${refreshToken.slice(-12)}` : 'refreshToken 이 없다'}
          {usedRefreshToken ? ` · 밀려난 것 …${usedRefreshToken.slice(-12)}` : ''}
        </p>
        <p className="mt-2 text-xs text-faint">
          두 번째 버튼은 회전부터 지난 시간으로 판정한다. 서버의 회전 시각은 모르므로 두 재발급을
          보내기 전과 받은 뒤의 시각으로 서버가 잰 경과를 <b>아래 끝</b>(첫 응답부터 둘째 요청까지)과{' '}
          <b>위 끝</b>(첫 요청부터 둘째 응답까지) 사이로 묶는다. 위 끝이 {REUSE_GRACE_SECONDS}초 이하면
          유예 안이라 200 이, 아래 끝이 {REUSE_GRACE_SECONDS}초를 넘으면 유예 밖이라 401 A002 가
          정상이고, 그 사이의 경계에서는 둘 다 정상이다. 회전 뒤 이 탭의 Refresh Token 이 그 회전이 준
          값이 아니면(다시 회전했거나 다시 로그인했거나 비었다) 시간과 상관없이 401 A002 가 정상이다.
          그 밖의 실패는 판정하지 않고 오류로 보인다.
        </p>
        <p className="mt-2 text-xs text-faint">
          화면이 보지 못하는 일이 있으면 정본대로의 답도 기대와 다른 답으로 칠해질 수 있다 — 그 회전
          뒤 이 탭이 모르게 서버의 그 세션 행이 바뀐 것(같은 계정의 다른 곳 로그인, 복제한 탭의
          회전·로그아웃, 비밀번호 변경·재설정·탈퇴, 두 번째 버튼이 도는 사이 이 탭의 자동 재발급),
          이 탭에 다른 계정의 세션이 들어선 것, 회전이 첫 버튼의 두 시각 밖에서 일어난 것(첫 버튼과
          겹친 다른 재발급이 먼저 회전했다), 두 시계의 빠르기 차이와 서버 시계의 조정이다. 첫 버튼이
          실패하면 회전 정보를 비우므로 다시 회전할 때까지 두 번째 버튼은 눌리지 않는다.
        </p>
      </Panel>

      <Panel title="요청 보내기">
        <Field label="대상">
          <Select value={target} onChange={(e) => setTarget(e.target.value)}>
            {TARGETS.map((t) => (
              <option key={t.path} value={t.path}>
                {t.label}
              </option>
            ))}
          </Select>
        </Field>

        <div className="mt-3 space-y-2">
          {PRESETS.map((p) => (
            <div key={p.label} className="flex items-center gap-2">
              <Button className="w-56 justify-start" onClick={() => void fire(p.value)}>
                {p.label}
              </Button>
              <span className="text-xs text-faint">{p.expect}</span>
            </div>
          ))}
        </div>

        <form
          className="mt-4 flex items-end gap-2 border-t border-line-soft pt-4"
          onSubmit={(e) => {
            e.preventDefault();
            void fire(raw);
          }}
        >
          <div className="flex-1">
            <Field label="직접 입력한 토큰" hint="Bearer 접두어는 자동으로 붙는다">
              <Input value={raw} onChange={(e) => setRaw(e.target.value)} className="font-mono" />
            </Field>
          </div>
          <Button type="submit" variant="primary">
            보내기
          </Button>
        </form>

        {result ? (
          <div
            className={
              resultKind === 'ok'
                ? 'mt-3 rounded-md border border-line bg-success-50 px-3 py-2 text-sm text-success-600'
                : 'mt-3 rounded-md border border-line bg-warn-50 px-3 py-2 text-sm text-warn-600'
            }
          >
            {resultKind === 'ok' ? '' : '기대와 다른 답이다 — '}
            {result}
          </div>
        ) : null}
        <div className="mt-3">
          <ErrorBox error={error} />
        </div>
        <p className="mt-3 text-xs text-faint">
          결과는 아래 요청 기록에도 남는다. 만료 토큰은 여기서 만들 수 없다 — 개인키로 서명해야
          하고 그 키는 이 저장소에 없다. 만료를 보려면 30분을 기다리거나 서버 쪽에서 서명한다.
        </p>
      </Panel>
    </div>
  );
}
