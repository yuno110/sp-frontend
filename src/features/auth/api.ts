import http, { requireTokens, unwrap } from '@/lib/api/client';
import type { ApiResponse, Page, TokenResponse } from '@/lib/api/types';

/**
 * auth-service. 정본은 sp-docs/api-contract.md §2 다.
 *
 * **로그인·재발급, 계정 생성과 이메일 중복 확인(§2.2·§2.3), §2.4 의 무인증 요청은 `Authorization` 을 싣지 않는다** — 그 요청에
 * `{ headers: { Authorization: null } }` 를 준다(CLAUDE.md 「경계」). 정하지 않으면 요청 인터셉터가 스토어의 Access Token 을
 * 싣고(lib/api/client.ts), 서버의 bearer 필터는 무인증 경로에서도 실린 토큰을 검증해 핸들러에 닿기 전에 401 로 끊는다 — 만료면
 * `A003`, 잘못된 토큰이면 `A002` 다(sp-auth 의 `SecurityConfigTest` 가 로그인·인증 확인·이메일 중복 확인 경로에서 묶었다, AU-13).
 */

export interface AccountCreated {
  accountId: number;
  email: string;
}

export interface MyAccount {
  email: string;
  /** `account.created_at`. 오프셋 없음, 소수부는 저장값에 따른다(§2.2). */
  createdAt: string;
}

/** 가입 1단계. 무인증이다. */
export function createAccount(email: string, password: string) {
  return unwrap(
    http.post<ApiResponse<AccountCreated>>(
      '/api/v1/accounts',
      { email, password },
      { headers: { Authorization: null } },
    ),
  );
}

/**
 * 자격증명 필드 이름은 `password` 다 — 하나뿐이면 그 이름이 기본이다(§2.2). 무인증이라 Access Token 을 싣지 않는다(이 파일 머리 주석) —
 * 실으면 만료된 토큰을 든 탭의 로그인이 자격증명을 보이기도 전에 401 이 된다.
 */
export async function login(email: string, password: string) {
  return requireTokens(
    await unwrap(
      http.post<ApiResponse<TokenResponse>>(
        '/api/v1/auth/login',
        { email, password },
        { headers: { Authorization: null } },
      ),
    ),
  );
}

/**
 * 인증 메일 재발송(§2.4). 무인증이다. **202 의 본문은 `data: null` 이라 `unwrap` 을 쓰지 않는다** — `unwrap` 은 data 가 없는 2xx 를
 * 계약 위반으로 본다. 202 는 계정의 상태를 말하지 않는다 — 계정이 없거나 탈퇴했거나 이미 인증됐어도 같은 답이다.
 */
export async function resendVerification(email: string): Promise<void> {
  await http.post<ApiResponse<null>>(
    '/api/v1/accounts/email-verification',
    { email },
    { headers: { Authorization: null } },
  );
}

/**
 * 이메일 인증 확인(§2.4). 무인증이다 — 링크를 연 탭이 로그인돼 있지 않아도 되고, 다른 계정으로 로그인돼 있어도 그 세션과 상관없다.
 * 성공은 204 이고 본문이 없다. **토큰을 주지 않는다** — 로그인은 따로 한다.
 */
export async function confirmEmailVerification(token: string): Promise<void> {
  await http.post('/api/v1/accounts/email-verification/confirm', { token }, { headers: { Authorization: null } });
}

/**
 * 비밀번호 재설정 요청(§2.4). 무인증이다. 본문은 `email` 이다 — 202 의 본문은 `data: null` 이라 `unwrap` 을 쓰지 않고, 202 는 계정의
 * 상태를 말하지 않는다. 메일이 나가는지는 서버의 뒤 작업이 정한다(requirements/member.md §11.3).
 */
export async function requestPasswordReset(email: string): Promise<void> {
  await http.post<ApiResponse<null>>(
    '/api/v1/accounts/password-reset',
    { email },
    { headers: { Authorization: null } },
  );
}

/**
 * 비밀번호 재설정 확인(§2.4). 무인증이다 — 링크를 연 탭의 세션과 상관없다. 성공은 204 이고 본문이 없다. **토큰을 주지 않는다** — 로그인은
 * 새 비밀번호로 따로 한다. 본문에 새 비밀번호와 링크의 토큰이 있다 — 실패를 쥐는 쪽은 본문을 비운 사본을 쥔다(lib/api/withoutRequestBody.ts).
 */
export async function confirmPasswordReset(token: string, newPassword: string): Promise<void> {
  await http.post(
    '/api/v1/accounts/password-reset/confirm',
    { token, newPassword },
    { headers: { Authorization: null } },
  );
}

/**
 * 응답은 로그인과 같은 `TokenResponse` 다(§2.1). **Refresh Token 도 회전 발급된다** —
 * 응답의 둘을 함께 저장해야 하고, 그러지 않으면 10초 유예 밖에서는 두 번째 갱신부터 막힌다.
 *
 * 화면에서 손으로 재발급해 볼 때 쓴다(`/tokens`). **인터셉터는 이 함수를 쓰지 않는다** —
 * 그쪽은 재시도 인터셉터가 달리지 않은 별도 인스턴스가 필요해서 `lib/api/client.ts` 안에
 * 사본을 갖는다. 본문 모양(`{ refreshToken }`)이 두 곳에 있으므로 한쪽만 고치지 않는다.
 */
export async function reissue(refreshToken: string) {
  // **Authorization 을 떼고 보낸다.** 이 경로는 무인증이고(§2.1 의 인증 칸이 `-` 다),
  // 헤더가 붙으면 bearer 필터가 인가 평가보다 먼저 돌아 **만료된 Access Token 이
  // 재발급 핸들러에 닿기 전에 401 A003 을 만든다.** 그러면 Refresh Token 을 읽어 보지도
  // 못한 실패가 "Refresh Token 만료" 로 읽힌다 — 자동 경로(`lib/api/client.ts` 의
  // `reissueHttp`)는 토큰을 주입하는 인터셉터가 없어 애초에 붙지 않는다.
  return requireTokens(
    await unwrap(
      http.post<ApiResponse<TokenResponse>>(
        '/api/v1/auth/reissue',
        { refreshToken },
        { headers: { Authorization: null } },
      ),
    ),
  );
}

/**
 * 본문의 Refresh Token 이 그 계정의 저장값이나 직전 토큰과 같을 때만 서버가 그 행을 지우고, 아니면 아무것도 하지 않고 204 다(§9.5,
 * requirements/member.md §6.4). 그래서 **로그아웃을 시작한 세션의** Refresh Token 을 부르는 쪽이 넘긴다 — 지금 스토어의 값을 여기서 읽지
 * 않는다(components/Layout.tsx).
 */
export function logout(refreshToken: string) {
  return http.post('/api/v1/auth/logout', { refreshToken });
}

/** 이메일과 가입일 둘만 온다. `accountId` 는 없다(§2.2). */
export function getMyAccount() {
  return unwrap(http.get<ApiResponse<MyAccount>>('/api/v1/accounts/me'));
}

export function checkEmail(email: string) {
  return unwrap(
    http.get<ApiResponse<{ available: boolean }>>('/api/v1/accounts/check-email', {
      params: { email },
      headers: { Authorization: null },
    }),
  );
}

/** 비밀번호가 둘이라 이름이 갈린다 — 여기만 `currentPassword` 다(§2.2). */
export function changePassword(currentPassword: string, newPassword: string) {
  return http.patch('/api/v1/accounts/me/password', { currentPassword, newPassword });
}

/** 탈퇴 1단계. 본문으로 비밀번호를 재확인한다. 이미 탈퇴했으면 검증 없이 204 다(§2.2). */
export function withdrawAccount(password: string) {
  return http.delete('/api/v1/accounts/me', { data: { password } });
}

/** 계정의 역할 — `Role` 의 값이다(§2.5, §6). */
export type AccountRole = 'USER' | 'ADMIN';

/** 계정 목록의 정렬. 화이트리스트 enum 이다(§2.5) — `latest` 는 `created_at DESC, id DESC`, `email` 은 `email ASC, id ASC`. */
export type AccountSort = 'latest' | 'email';

/** 계정 목록의 최대 `size`. 넘으면 서버가 이 값으로 자른다(§2.5) — 프로필 일괄 조회의 상한과 같은 값이다(§3.2). */
export const ACCOUNT_PAGE_SIZE_MAX = 50;

/** 이메일 검색어의 최대 길이. 넘으면 400 `C001` 이다(§2.5). */
export const ACCOUNT_EMAIL_FILTER_MAX = 100;

/**
 * 계정 목록의 원소 — 키는 §2.5 의 표다(§9.12). 비밀번호·인증 시각·잠금 시각은 오지 않는다 — 상태만 온다. 닉네임도 없다 — member 의
 * 일괄 조회(features/member/api.ts 의 `getProfiles`)로 따로 받는다.
 */
export interface AccountSummary {
  /** `account.id` (= `accountId`). member 의 일괄 조회에 넘기는 값이다. */
  id: number;
  email: string;
  role: AccountRole;
  deleted: boolean;
  /** `account.created_at`. 오프셋 없음(§2.5). */
  createdAt: string;
  emailVerified: boolean;
  /** 그 이메일의 로그인 잠금이 지금 걸려 있는가. */
  locked: boolean;
}

export interface AccountListParams {
  page: number;
  size: number;
  sort: AccountSort;
  /** 부분 일치. 공백뿐이면 보내지 않는다 — 서버도 그때 없음으로 본다(§2.5). */
  email?: string;
  /** 없으면 두 역할 모두다. */
  role?: AccountRole;
  /** 없으면 탈퇴 여부와 상관없이 둘 다다. */
  deleted?: boolean;
}

/**
 * 계정 목록 (ADMIN). ADMIN 이 아니면 403 `A004` 다 — 판정은 서버의 Service 계층이다(§2.5, security.md §5.1). 정하지 않은 조건은 보내지
 * 않는다. `email` 은 앞뒤 공백을 잘라 보낸다 — 서버는 공백뿐인 값만 「없음」 으로 보고 그 밖의 값은 자르지 않으므로(§2.5) 자르는 것은 이
 * 화면의 결정이다. 붙여 넣은 검색어의 앞뒤 공백이 결과를 비우지 않게 한다.
 */
export function listAccounts(params: AccountListParams) {
  const query: Record<string, string | number | boolean> = {
    page: params.page,
    size: params.size,
    sort: params.sort,
  };
  const email = params.email?.trim();
  if (email) query.email = email;
  if (params.role) query.role = params.role;
  if (params.deleted !== undefined) query.deleted = params.deleted;
  return unwrap(http.get<ApiResponse<Page<AccountSummary>>>('/api/v1/accounts', { params: query }));
}
