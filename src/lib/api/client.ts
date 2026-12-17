import axios, { AxiosError, AxiosHeaders, type AxiosRequestConfig, type InternalAxiosRequestConfig } from 'axios';
import { baseUrlFor, serviceOf } from './services';
import type { ApiResponse, ErrorResponse, FieldError, TokenResponse } from './types';
import {
  ERROR_SENTENCES,
  NO_RESPONSE,
  UNEXPECTED,
  tooManyRequests,
  type Meanings,
  type Recovery,
  type Sentence,
} from './errorCodes';
import { useAuthStore } from '@/stores/authStore';
import { useApiLogStore } from '@/stores/apiLogStore';
import { DEV_ONLY } from '@/lib/devOnly';

/**
 * HTTP 클라이언트. 주소는 경로 접두어로 갈라진다(services.ts).
 *
 * 인터셉터 구조(요청에 토큰 주입 → 401 에 재발급 후 원요청 1회 재시도 → 대기열로
 * 동시 401 합치기)는 jworksuite6 의 `src/lib/api/interceptors.ts` 패턴을 따랐다.
 * 엔드포인트와 조건은 이 프로젝트의 계약이다 — 재발급은 `POST /api/v1/auth/reissue` 이고
 * 본문은 `{ refreshToken }` 이다(sp-docs/api-contract.md §2.1).
 */
const http = axios.create({
  timeout: 10_000,
  headers: { 'Content-Type': 'application/json' },
});

/**
 * 재발급 전용. **재시도 인터셉터를 달지 않는다** — 재발급이 401 이면 다시 재발급하면 안 된다.
 * 다만 **기록은 남긴다.** 재발급 왕복이 패널에서 빠지면 "세 서비스가 엮이는 모습을 본다" 는
 * 목적에서 하필 그 상호작용이 사라진다(만료는 30분 + 스큐 60초마다 통상 사용에서 밟힌다).
 */
const reissueHttp = axios.create({ timeout: 10_000 });

reissueHttp.interceptors.request.use((config) => {
  (config as Retryable)._startedAt = performance.now();
  return config;
});

reissueHttp.interceptors.response.use(
  (res) => {
    log(res.config, res.status, res.data, null);
    return res;
  },
  (error: AxiosError<ApiResponse<unknown>>) => {
    if (error.response) log(error.config, error.response.status, error.response.data, null);
    else log(error.config, null, null, error.message);
    return Promise.reject(error);
  },
);

interface Retryable extends InternalAxiosRequestConfig {
  _retried?: boolean;
  _logged?: boolean;
  _startedAt?: number;
  /** 이 요청의 세션(stores/authStore.ts 의 `sessionGeneration`) — 보낸 때의 세션이거나 `inSession` 이 정한 세션이다. */
  _sessionGeneration?: number;
  /** 화면이 결과를 기다리는 요청을 다른 요청의 401과 구분한다. */
  _noticeId?: symbol;
}

/** 재발급 경로. 이 경로의 401 은 복구 대상이 아니다 — 아래 인터셉터가 그렇게 가른다. */
const REISSUE_PATH = '/api/v1/auth/reissue';

/**
 * 보낸 Refresh Token 이 더 이상 스토어의 값이 아니다 — 그 세션은 끝났거나(로그아웃·탈퇴) 바뀌었다(다시 로그인). 그 세션의 재발급
 * 결과는 지금 세션의 일이 아니므로 **어떻게 끝났든** 토큰을 바꾸지 않고, 이유를 남기지 않고, 원요청을 다시 보내지 않는다. 거부로
 * 끝났으면 문자열이 같아도 세션이 바뀌었는지 함께 본다(`reissue`).
 */
class SupersededReissue extends Error {}

/**
 * 계약이 재발급의 거부로 정한 응답인가 — 401 `A002`·`A003` 뿐이다(api-contract.md §2.1·§8.5). 이 답만 그 Refresh Token 이 끝났다는
 * 서버의 판정이다. 그 밖의 응답과 응답 없음으로는 토큰을 비우지 않는다 — 비우면 재발급 주소의 오설정과 auth 의 장애가 로그아웃이
 * 된다. 401 `A001` 도 거부가 아니다 — 토큰을 보내지 않은 요청의 답이고 이 화면은 빈 값을 보내지 않는다.
 */
function isReissueRejection(e: unknown): boolean {
  if (!axios.isAxiosError(e) || e.response?.status !== 401) return false;
  const code = errorOf(e)?.code;
  return code === 'A002' || code === 'A003';
}

/**
 * 2xx 인데 토큰이 없는 응답은 받지 않는다 — 계약에 없는 응답이고(api-contract.md §2.1) 받아 두면 Access Token 없이 로그인한 듯한 화면이
 * 되거나 회전된 Refresh Token 이 유실된다. 로그인과 재발급의 응답이 같은 모양이라(§2.1) 이 한 자리로 판단한다.
 */
export function requireTokens(token: TokenResponse | null | undefined): TokenResponse {
  if (!token?.accessToken || !token.refreshToken) throw new Error('응답에 토큰이 없다');
  return token;
}

async function reissue(refreshToken: string): Promise<string> {
  // 결과는 보낸 토큰이 아직 스토어의 값일 때만 반영한다. 그 사이 토큰이 바뀌었으면(되살리는 창의 로그인, 로그아웃, 탈퇴) 늦게 끝난
  // 이 재발급이 그것을 지우거나 덮거나 되살리지 않는다.
  const unchanged = () => useAuthStore.getState().refreshToken === refreshToken;
  const generation = useAuthStore.getState().sessionGeneration;
  let token: TokenResponse | null | undefined;
  try {
    const res = await reissueHttp.post<ApiResponse<TokenResponse>>(
      REISSUE_PATH,
      { refreshToken },
      { baseURL: baseUrlFor(REISSUE_PATH), headers: { 'Content-Type': 'application/json' } },
    );
    token = res.data?.data;
  } catch (e) {
    if (!unchanged()) throw new SupersededReissue('그 사이 토큰이 바뀌었다');
    // 토큰을 비우는 것은 계약의 거부뿐이다(isReissueRejection). 나머지는 Refresh Token 을 그대로 두고 실패만 전한다. 새로고침이
    // auth 를 거치므로, 지우면 auth 의 장애가 로그아웃이 된다.
    if (isReissueRejection(e)) {
      // 거부는 세션도 본다 — 새 세션의 Refresh Token 이 보낸 값과 같으면 문자열로는 앞 세션의 거부가 새 세션을 지운다. 성공은
      // 문자열로 판단한다 — 서버가 그 값을 회전했으므로 받은 토큰을 버리면 10초 유예 밖에서는 그 세션의 다음 재발급이 거부된다.
      if (useAuthStore.getState().sessionGeneration !== generation) throw new SupersededReissue('그 사이 세션이 바뀌었다');
      useAuthStore.getState().clear();
    }
    throw e;
  }
  if (!unchanged()) throw new SupersededReissue('그 사이 토큰이 바뀌었다');
  // 2xx 인데 토큰이 없는 응답도 계약의 거부가 아니다 — 재발급 주소의 오설정도 이렇게 올 수 있다. 토큰을 비우지 않고 실패만 전한다.
  const fresh = requireTokens(token);
  // Refresh Token 도 회전 발급되므로 둘을 함께 저장한다 — accessToken 만 받으면
  // 회전된 refreshToken 이 유실되고 10초 유예 밖에서는 두 번째 갱신부터 막힌다(api-contract.md §2.1).
  useAuthStore.getState().setReissuedTokens(fresh);
  return fresh.accessToken;
}

/** 도는 재발급과 그 답을 기다리는 원요청의 401. 보낸 Refresh Token 마다 하나다. */
const inFlight = new Map<string, { promise: Promise<string>; expired: AxiosError[] }>();

type SessionNotice = (failure: unknown, ownRequest: boolean) => unknown;
let pendingNotice: { id: symbol; generation: number; notice: SessionNotice } | undefined;

/** 보호 화면이 요청을 기다리는 도중 다른 요청으로 세션이 끝나도 그 화면의 결과를 이어 보인다. */
export function registerSessionNotice(generation: number, notice: SessionNotice) {
  const id = Symbol();
  pendingNotice = { id, generation, notice };
  const release = () => {
    // 이전 화면의 늦은 응답이 지금 화면의 등록을 지우지 않는다.
    if (pendingNotice?.id === id) pendingNotice = undefined;
  };
  return { id, release };
}

function sessionFailure(expired: AxiosError[], reissueError: unknown, generation: number) {
  // 401 복구에서는 원요청의 실패, 새로고침 복원에서는 재발급 자체의 실패를 보인다.
  const cause = expired.at(-1) ?? reissueError;
  if (pendingNotice?.generation !== generation) return cause;
  const { id, notice } = pendingNotice;
  pendingNotice = undefined;
  const own = expired.find((error) => (error.config as Retryable | undefined)?._noticeId === id);
  return notice(own ?? cause, own !== undefined);
}

/**
 * 지금 세션의 Access Token 을 다시 받는다. **같은 Refresh Token 으로 도는 재발급이 있으면 새로 쏘지 않고 그것을 같이 기다린다.**
 * 부트스트랩(`restoreSession`)과 401 복구가 이 한 자리를 탄다 — 같은 Refresh Token 으로 두 번 재발급하면 하나가 회전의 조건부
 * UPDATE 에 진다(api-contract.md §2.1). 2026-11-11 D-17 뒤로 진 쪽도 회전부터 10초 안이면 유예로 200 이지만(requirements/member.md
 * §6.3) 같은 Refresh Token 의 재발급을 하나로 합치는 F-02 의 요구는 그대로다(sp-docs/plan/phase2.md F-02).
 *
 * 보낸 값이 지금 값과 다른 재발급(앞 세션의 재발급)은 기다리지 않는다 — 그 결과는 `reissue()` 가 버리고, 기다리면 지금 세션의 요청이 그
 * 응답이 올 때까지 멈춘다. 세대로 가르지 않고 보낸 값으로 묶는다 — F-02 가 합치는 단위를 Refresh Token 의 값으로 정했고
 * (「같은 Refresh Token 으로 동시에 일어나는 재발급을 하나로 합친다」·「보낸 Refresh Token 이 지금 값과 다른 재발급은 기다리지 않는다」),
 * 결과도 보낸 값이 아직 스토어의 값일 때만 반영한다(`reissue()`). AU-35 뒤로 Refresh Token 은 난수라 같은 계정이 같은 초에 받아도 값이
 * 다르므로(requirements/member.md §6.2 의 블록인용) 서버가 준 값이면 다시 로그인한 세션이 앞 세션의 재발급을 함께 기다리지 않는다. 함께
 * 기다린 요청을 다시 보낼지는 401 복구가 세대로 따로 정한다.
 */
function refreshAccessToken(error?: AxiosError): Promise<string> {
  const { refreshToken, sessionGeneration } = useAuthStore.getState();
  if (!refreshToken) return Promise.reject(new SupersededReissue('refreshToken 이 없다'));
  let flight = inFlight.get(refreshToken);
  if (!flight) {
    const expired: AxiosError[] = [];
    const promise = reissue(refreshToken)
      .catch((e: unknown) => {
        // 세션을 잇지 못한 이유는 재발급마다 한 번만 남긴다. 기다리던 요청마다 쓰면 뒤의 401이 앞의 결과를 덮는다.
        // 토큰을 비울지는 reissue가 정한다. 그 사이 세션이 바뀌었으면 이 실패가 끝낸 것이 아니다.
        if (!(e instanceof SupersededReissue) && useAuthStore.getState().accessToken === null) {
          useAuthStore.getState().setSessionFailure(sessionFailure(expired, e, sessionGeneration));
        }
        throw e;
      })
      .finally(() => inFlight.delete(refreshToken));
    flight = { promise, expired };
    inFlight.set(refreshToken, flight);
  }
  if (error) flight.expired.push(error);
  return flight.promise;
}

/**
 * 새로고침 뒤 세션을 되살린다. Access Token 은 메모리에만 있으므로(stores/authStore.ts) 영속된
 * Refresh Token 으로 다시 받는다.
 *
 * 되살리는 동안 여러 번 불려도 재발급은 한 번이다 — StrictMode 는 개발 중 효과를 두 번 실행한다.
 * 끝난 뒤에 불리면 재발급하지 않는다. 끝나면 성공이든 실패든 `restoring` 을 내린다.
 *
 * 실패를 다시 던지지 않는다 — 판정은 스토어의 상태가 한다. 계약의 거부면 `reissue()` 가 토큰을 비우고, 그 밖의 실패면
 * Refresh Token 을 남겨 다음 새로고침이 다시 묻는다. 결과는 이 재발급이 받은 Access Token 이고, 실패했으면 null 이다.
 */
export function restoreSession(): Promise<string | null> {
  const { restoring, accessToken } = useAuthStore.getState();
  if (!restoring) return Promise.resolve(accessToken);
  return refreshAccessToken()
    .catch(() => null)
    .finally(() => useAuthStore.setState({ restoring: false }));
}

http.interceptors.request.use((config) => {
  const path = config.url ?? '';
  config.baseURL = baseUrlFor(path);
  (config as Retryable)._startedAt = performance.now();
  // 토큰을 읽는 것과 같은 자리에서 세션을 찍는다 — 아래 401 복구가 이 값으로 가른다. 이미 찍혀 있으면 덮지 않는다. 재시도와 `inSession`
  // 의 요청이다 — 덮으면 앞 세션의 요청이 지금 세션의 것이 되어 그 401 이 지금 세션의 토큰으로 복구된다.
  (config as Retryable)._sessionGeneration ??= useAuthStore.getState().sessionGeneration;

  // 토큰을 명시적으로 지정한 요청(토큰 실험 화면, 무인증 경로)은 건드리지 않는다.
  //
  // **헤더를 떼는 일은 이 분기가 하지 않는다. 측정값이다.** `Authorization: null` 을 준
  // 요청은 여기서 `null` 로 보이므로 위 조건(`undefined`)에 걸리지 않아 **주입을 건너뛰고**,
  // axios 가 null 헤더를 전송하지 않는다. 아래 `delete` 를 지워도 헤더는 붙지 않았다
  // (테스트 26건 그대로 통과) — 의도를 코드에 남기려고 두는 것이고 **없애도 동작은 같다.**
  // 반대로 `{ headers: { Authorization: null } }` 자체를 빼면 `Bearer <만료 토큰>` 이
  // 붙는다(그 양성 대조는 실패한다). 즉 일하는 것은 **호출 측의 null 지정**이다.
  if (config.headers.Authorization === undefined) {
    const { accessToken } = useAuthStore.getState();
    if (accessToken) config.headers.Authorization = `Bearer ${accessToken}`;
  } else if (config.headers.Authorization === null) {
    delete config.headers.Authorization;
  }
  return config;
});

/**
 * 앞서 찍어 둔 세션으로 보내는 요청의 설정 — 그 세션의 토큰을 싣는다. 세션이 바뀐 뒤에도 그 세션이 시작한 일을 마쳐야 하는 자리가 쓴다(탈퇴의
 * 둘째 단계). 세션이 그대로면 401 복구도 그대로고, 바뀌었으면 원래의 401 이 전해진다 — 지금 세션의 토큰으로 다시 나가지 않는다. 토큰이 없으면
 * 헤더를 싣지 않는다 — 비워 두면(`undefined`) 위 인터셉터가 지금 세션의 토큰을 붙인다.
 */
export function inSession(accessToken: string | null, generation: number): AxiosRequestConfig {
  const config = {
    headers: { Authorization: accessToken === null ? null : `Bearer ${accessToken}` },
    _sessionGeneration: generation,
  };
  return config;
}

/**
 * 그 요청이 실제로 실은 Access Token — 응답의 설정에서 읽는다. 401 복구로 다시 보낸 요청이면 그 설정이라 재발급으로 받은 토큰이다. 위
 * 인터셉터와 `inSession` 이 싣는 `Bearer <토큰>` 이 아니면 null 이다 — 그때 무엇을 할지는 부르는 쪽이 정한다.
 */
export function sentAccessToken(config: InternalAxiosRequestConfig): string | null {
  const value: unknown = config.headers.Authorization;
  if (typeof value !== 'string' || !value.startsWith('Bearer ')) return null;
  return value.slice('Bearer '.length) || null;
}

/** 요청 기록을 남긴다. **프로덕션 빌드에서는 모으지 않는다** — 보여줄 패널이 없다(lib/devOnly.ts). */
function log(config: AxiosRequestConfig | undefined, status: number | null, body: unknown, transportError: string | null) {
  if (!DEV_ONLY) return;
  const path = config?.url ?? '';
  const started = (config as Retryable | undefined)?._startedAt;
  const error = (body as ApiResponse<unknown> | undefined)?.error ?? null;
  useApiLogStore.getState().push({
    method: (config?.method ?? 'get').toUpperCase(),
    path,
    service: serviceOf(path),
    status,
    code: error?.code ?? null,
    message: error?.message ?? null,
    fields: (error?.fieldErrors ?? []).map((f) => `${f.field}: ${f.message}`),
    ms: started ? Math.round(performance.now() - started) : 0,
    transportError,
  });
}

http.interceptors.response.use(
  (res) => {
    log(res.config, res.status, res.data, null);
    return res;
  },
  async (error: AxiosError<ApiResponse<unknown>>) => {
    const original = error.config as Retryable | undefined;
    const status = error.response?.status ?? null;
    const code = error.response?.data?.error?.code ?? null;

    // 만료(A003)만 재발급으로 복구한다. A001·A002 는 재발급으로 복구하지 않는다.
    //
    // **재발급 요청 자신의 401 은 복구 대상이 아니다.** `/tokens` 의 수동 재발급은
    // 인터셉터가 달린 이 인스턴스를 쓰므로, 가르지 않으면 그 401 을 "복구할 수 있다" 고
    // 보고 같은 토큰으로 한 번 더 쏜 뒤 세션을 비운다.
    //
    // **요청을 보낸 뒤 세션이 바뀌었으면 복구하지 않는다.** 그 401 은 지금 세션의 일이 아니다 — 지금 세션의 토큰으로 다시 보내면
    // 앞 세션의 본문이 새 세션의 이름으로 들어간다. 원래의 401 을 아래에서 그대로 돌려준다.
    const isReissue = original?.url === REISSUE_PATH;
    const sameSession = () => original?._sessionGeneration === useAuthStore.getState().sessionGeneration;
    if (status === 401 && code === 'A003' && original && !original._retried && !isReissue && sameSession()) {
      original._retried = true;
      // **복구하기 전에 그 401 을 먼저 남긴다.** 재시도가 성공하면 아래 log 에 닿지 못하므로,
      // 여기서 적지 않으면 성공한 복구는 흔적이 없고 실패한 복구만 보인다 — 하필
      // 세 서비스가 엮이는 자리가 패널에서 사라진다.
      log(original, status, error.response?.data, null);
      original._logged = true;
      try {
        const fresh = await refreshAccessToken(error);
        // 재발급을 기다리는 사이에 세션이 바뀌었으면 다시 보내지 않는다. 재발급은 Refresh Token 문자열로 가르므로, 다시 로그인한 세션의
        // 값이 보낸 값과 같으면 그 판단을 지난다.
        if (sameSession()) {
          original.headers.Authorization = `Bearer ${fresh}`;
          // 재시도는 같은 config 객체로 나간다. 표시를 지우지 않으면 **재시도가 실패해도
          // 그 실패가 기록되지 않는다** — 중복을 막으려다 새 구멍을 내는 자리다.
          original._logged = false;
          return http.request(original);
        }
      } catch {
        // 세션을 잇지 못한 이유는 refreshAccessToken이 남겼다. 각 요청에는 원래의 401을 아래에서 그대로 돌려준다.
      }
    }

    // 위에서 이미 적었으면 다시 적지 않는다. 재발급이 **실패한** 경로가 여기로 흘러
    // 같은 401 을 두 번 남기던 결함이다 — 기록을 믿을 수 없게 만든다.
    if (original?._logged) {
      return Promise.reject(error);
    }
    if (error.response) {
      log(original, status, error.response.data, null);
    } else {
      // 응답이 아예 없다 — CORS 거부·연결 거부·타임아웃. 업무 오류와 구별해 적는다.
      log(original, null, null, error.message);
    }
    return Promise.reject(error);
  },
);

/** 서버가 보낸 `error` 를 그대로 꺼낸다. 응답이 없으면 null 이다. */
export function errorOf(e: unknown): ErrorResponse | null {
  if (axios.isAxiosError(e)) {
    return (e.response?.data as ApiResponse<unknown> | undefined)?.error ?? null;
  }
  return null;
}

/** 화면에 보여줄 오류. 그리는 것은 components/ui.tsx 의 `ErrorBox`·`ErrorLine` 이다. */
export interface ErrorView {
  /** 사용자에게 보여줄 문장. */
  text: string;
  /** 보조 정보로 남기는 식별자 — 서버의 코드이고, 오류 본문이 없는 응답이면 HTTP 상태다. 응답이 없거나 화면 쪽 예외면 null. */
  code: string | null;
  recovery: Recovery | null;
  fieldErrors: FieldError[];
  /** 오류 응답의 모양이 아닌 실패의 원문. 사용자에게 보여줄 문장이 아니라서 개발 빌드에서만 그린다. */
  detail: string | null;
  /** 응답의 `Retry-After`(초). 없거나 읽지 못하면 null 이다 — `retryAfterOf`. */
  retryAfter: number | null;
}

/**
 * 오류 응답의 `Retry-After` 를 초로 읽는다. 정본의 값은 초 정수다 — 창이 끝날 때까지 남은 초의 올림이고 최소 1 이다
 * (sp-docs/security.md §10, api-contract.md §8.1·§9.13). 그 모양(1 이상의 십진 정수)이 아니면 null 이다 — HTTP 가 허용하는
 * 날짜 형식도 정본이 쓰지 않으므로 읽지 않는다. 0 은 정본의 최소값 밖이고 「0초 뒤」 라고 말할 수도 없다.
 *
 * 직접 호출 모드에서 브라우저가 이 헤더를 스크립트에 보이는 것은 서버의 노출 설정이고(security.md §1.1), 노출되지 않으면 여기서는
 * 없는 것과 같다 — 그때도 문장은 초 없이 나가고 코드는 남는다. 그 노출은 스텁으로 재지 못한다 — 2026-11-20 I-10 이 실서버에서
 * 쟀고, 직접 호출 모드의 화면(프로덕션 빌드)이 교차 출처 응답의 이 헤더를 읽어 그 초를 보였다(security.md §1.1).
 */
function retryAfterOf(e: unknown): number | null {
  if (!axios.isAxiosError(e) || !e.response) return null;
  // 이름의 대소문자를 가리지 않고 읽는다 — `AxiosHeaders.get` 이 그렇게 찾는다.
  const headers = AxiosHeaders.from(e.response.headers as Parameters<typeof AxiosHeaders.from>[0]);
  const value: unknown = headers.get('retry-after');
  if (typeof value !== 'string' || !/^\d+$/.test(value.trim())) return null;
  const seconds = Number(value.trim());
  return Number.isSafeInteger(seconds) && seconds >= 1 ? seconds : null;
}

/**
 * 서버의 `message` 대신 코드마다 정한 문장을 쓴다(errorCodes.ts). **코드와 `fieldErrors` 는 버리지 않는다** —
 * 문장을 다듬어도 코드가 남아야 무엇이 났는지 알 수 있다(AGENTS.md 불변식 9). 사전에 없는 코드는 서버
 * 메시지를 그대로 쓴다.
 *
 * 같은 코드가 엔드포인트마다 다른 뜻이면 그 엔드포인트를 부른 쪽이 `meanings` 를 넘긴다(errorCodes.ts 의
 * `MY_PROFILE`). 넘기지 않으면 기본 뜻이다.
 *
 * **`C009` 의 문장은 어느 화면에서든 `tooManyRequests` 하나가 만든다** — `Retry-After` 의 초가 있으면 그 초를 말하고, 없으면
 * 초 없이 말한다. 화면은 헤더를 읽지 않고 `meanings` 로 그 문장을 바꾸지 않는다(sp-docs/plan/phase2-frontend-integration.md F-10).
 */
export function describeError(e: unknown, meanings: Meanings = {}): ErrorView {
  const error = errorOf(e);
  const retryAfter = retryAfterOf(e);
  if (error) {
    const known: Sentence | undefined =
      error.code === 'C009' ? { text: tooManyRequests(retryAfter) } : (meanings[error.code] ?? ERROR_SENTENCES[error.code]);
    return {
      text: known ? known.text : error.message,
      code: error.code,
      recovery: known?.recovery ?? null,
      fieldErrors: error.fieldErrors ?? [],
      detail: null,
      retryAfter,
    };
  }
  if (axios.isAxiosError(e)) {
    if (!e.response) {
      return { text: NO_RESPONSE, code: null, recovery: null, fieldErrors: [], detail: null, retryAfter: null };
    }
    return {
      text: UNEXPECTED,
      code: `HTTP ${e.response.status}`,
      recovery: null,
      fieldErrors: [],
      detail: e.message,
      retryAfter,
    };
  }
  return {
    text: UNEXPECTED,
    code: null,
    recovery: null,
    fieldErrors: [],
    detail: e instanceof Error ? e.message : String(e),
    retryAfter: null,
  };
}

/** 한 필드의 오류 메시지들. 입력칸 옆에 그린다 — 요약에서 그 필드를 빼는 것은 `ErrorBox` 의 `inlineFields` 다. */
export function fieldMessages(e: unknown, field: string): string[] {
  return (errorOf(e)?.fieldErrors ?? []).filter((f) => f.field === field).map((f) => f.message);
}

/** `ApiResponse` 를 벗긴다. `success=false` 가 2xx 로 오는 경우는 계약에 없다. */
export async function unwrap<T>(p: Promise<{ data: ApiResponse<T> }>): Promise<T> {
  const res = await p;
  if (!res.data.success || res.data.data === null) {
    throw new Error(`계약 위반 응답: success=${res.data.success}, data=${JSON.stringify(res.data.data)}`);
  }
  return res.data.data;
}

export default http;
