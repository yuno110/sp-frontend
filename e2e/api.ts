import type { Page, Request } from '@playwright/test';

/**
 * API 스텁. 백엔드를 띄우지 않으므로 화면이 보내는 요청에 이 파일이 답한다(sp-docs/plan/phase2.md §7.2 F-05).
 * **경로와 응답의 모양은 sp-docs/api-contract.md 에서 온다** — 경로 표(§2~§4), 공통 응답(§7), 페이징(§7.1), 토큰(§9.2),
 * 오류 코드와 메시지(§8). 필드 오류의 문장은 sp-docs/requirements/member.md §2 와 phase2.md §7.2 F-03 의 예다.
 *
 * 경로로만 고른다 — 어느 서비스 주소로 갔는지는 보지 않는다. 주소 배정은 src/lib/api/services.test.ts 가 보고, 빌드의
 * CSP 가 허용하지 않은 주소로 가면 그 위반이 잡힌다(e2e/checks.ts).
 *
 * **preflight(OPTIONS)는 여기 오지 않는다.** 가로채기를 켜면 Playwright 가 직접 답한다(playwright-core 의
 * crNetworkManager). 그래서 이 스텁으로는 CORS 를 재지 못한다 — 실제 서비스와의 e2e(F-06)가 본다. 본 응답에는 허용
 * 오리진을 싣는다(sp-docs/security.md §1.1).
 */

export interface FieldError {
  field: string;
  message: string;
}

export interface Reply {
  status: number;
  body?: unknown;
  /** 더 싣는 응답 헤더 — 요청 수 제한의 `Retry-After` 가 쓴다(`tooMany`). */
  headers?: Record<string, string>;
}

/** 요청 하나의 답. 함수면 요청을 보고 답한다 — 앞선 요청에 따라 답이 바뀌는 흐름(가입)이 쓴다. 답을 미루려면 Promise 를 돌려준다. */
export type Answer = Reply | ((request: Request) => Reply | Promise<Reply>);

/** `METHOD 경로` → 답. 쿼리는 키에 넣지 않는다. */
export type Routes = Record<string, Answer>;

export const ok = (data: unknown, status = 200): Reply => ({ status, body: { success: true, data, error: null } });

export const NO_CONTENT: Reply = { status: 204 };

/** §8 의 코드 — 이 스텁이 쓰는 것만 둔다. */
const ERRORS = {
  C001: { status: 400, message: '잘못된 입력값입니다.' },
  C005: { status: 500, message: '서버 내부 오류가 발생했습니다.' },
  C008: { status: 413, message: '요청 크기가 허용 한도를 넘었습니다.' },
  C009: { status: 429, message: '요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.' },
  A002: { status: 401, message: '유효하지 않은 토큰입니다.' },
  A003: { status: 401, message: '만료된 토큰입니다.' },
  A004: { status: 403, message: '권한이 없습니다.' },
  M001: { status: 404, message: '프로필을 찾을 수 없습니다.' },
  M007: { status: 409, message: '탈퇴한 프로필입니다.' },
  P001: { status: 404, message: '게시글을 찾을 수 없습니다.' },
  P002: { status: 403, message: '게시글에 대한 권한이 없습니다.' },
  AT001: { status: 404, message: '첨부 파일을 찾을 수 없습니다.' },
  AT002: { status: 400, message: '허용하지 않는 파일 형식입니다.' },
  AT003: { status: 409, message: '게시글당 첨부 파일 수를 넘었습니다.' },
  P003: { status: 403, message: '공지를 작성하거나 변경할 권한이 없습니다.' },
  CM001: { status: 404, message: '댓글을 찾을 수 없습니다.' },
  CM003: { status: 400, message: '답글에는 답글을 달 수 없습니다.' },
  S002: { status: 403, message: '활성 프로필이 필요합니다.' },
  AU003: { status: 401, message: '이메일 또는 비밀번호가 일치하지 않습니다.' },
  AU005: { status: 401, message: '로그인 시도가 많아 잠시 로그인할 수 없습니다.' },
  AU006: { status: 403, message: '이메일 인증이 필요합니다.' },
  AU007: { status: 400, message: '링크가 유효하지 않거나 만료되었습니다.' },
} as const;

export const fail = (code: keyof typeof ERRORS, fieldErrors: FieldError[] = []): Reply => ({
  status: ERRORS[code].status,
  body: { success: false, data: null, error: { code, message: ERRORS[code].message, fieldErrors } },
});

/**
 * 요청 수 제한의 429 `C009`(api-contract.md §8.1·§9.13). `Retry-After` 는 초다. 교차 출처 응답이라 노출해야 화면의 스크립트가
 * 읽는다 — auth·member 가 `Retry-After` 를 노출하는 것(security.md §1.1)을 스텁도 따른다. 서버가 그렇게 하는지는 스텁으로 재지
 * 못한다(I-10). 요청 수 제한 자체는 재지 않는다 — 이 답은 화면이 그 응답을 어떻게 보이는지만 본다(F-10).
 */
export const tooMany = (retryAfter: number): Reply => ({
  ...fail('C009'),
  headers: { 'Retry-After': String(retryAfter), 'Access-Control-Expose-Headers': 'Retry-After' },
});

/** §7.1. 한 쪽짜리 페이지다. */
export const pageOf = (content: unknown[], size = 10) => ({
  content,
  page: 0,
  size,
  totalElements: content.length,
  totalPages: content.length > 0 ? 1 : 0,
  first: true,
  last: true,
});

export interface Who {
  accountId: number;
  role: 'USER' | 'ADMIN';
}

export const ME: Who = { accountId: 7, role: 'USER' };
/** 공지를 쓰는 역할(sp-docs/requirements/board.md §8). */
export const ADMIN: Who = { accountId: 1, role: 'ADMIN' };
export const OTHER_ID = 12;
export const WITHDRAWN_ID = 13;

const base64url = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

/** claim 은 §6 이다. 화면은 서명을 검증하지 않는다(src/lib/jwt.ts) — 서명 자리는 아무 값이다. */
function jwt(who: Who): string {
  const now = Math.floor(Date.now() / 1000);
  const claims = { sub: String(who.accountId), role: who.role, iss: 'auth-service', iat: now, exp: now + 1800 };
  return [base64url({ alg: 'RS256', kid: 'e2e' }), base64url(claims), 'e2e-signature'].join('.');
}

/** 로그인·재발급의 응답(§9.2). */
export const tokens = (who: Who) => ({
  grantType: 'Bearer',
  accessToken: jwt(who),
  refreshToken: `refresh-${who.accountId}-${Date.now()}`,
  accessTokenExpiresIn: 1800,
});

/** 이메일 인증의 두 요청(§2.4). 확인은 204 이고 토큰을 주지 않는다. 재발송은 계정이 있든 없든 202 다. */
export const CONFIRM_EMAIL = 'POST /api/v1/accounts/email-verification/confirm';
export const RESEND_VERIFICATION = 'POST /api/v1/accounts/email-verification';
/** 메일의 링크가 싣는 토큰 — 서버는 base64url 로 만든다. 링크는 토큰을 fragment 에 싣는다(sp-docs/requirements/member.md §11.5). */
export const LINK_TOKEN = 'Zm9v-YmFy_e2e-link';
export const VERIFY_LINK = `/verify-email#token=${LINK_TOKEN}`;

/**
 * 비밀번호 재설정의 요청과 확인(§2.4). 요청은 계정이 있든 없든 202 이고, 확인은 204 이고 토큰을 주지 않는다. 재설정 메일의 링크도 토큰을
 * fragment 에 싣는다(sp-docs/requirements/member.md §11.5).
 */
export const REQUEST_PASSWORD_RESET = 'POST /api/v1/accounts/password-reset';
export const CONFIRM_PASSWORD_RESET = 'POST /api/v1/accounts/password-reset/confirm';
export const RESET_LINK = `/reset-password#token=${LINK_TOKEN}`;

// ── 화면에 그릴 값. 이메일·닉네임·제목의 길이는 입력 제약의 끝으로 둔다 — 360px 폭에서 넘치는지 보려는 것이다
//    (sp-docs/requirements/member.md §2, requirements/board.md §4).

/** 띄어쓰기 없는 긴 낱말. 사용자가 붙여 넣는 주소가 그렇다. */
export const LONG_WORD = `https://example.com/${'segment/'.repeat(8)}end`;

export const EMAIL = `${'a'.repeat(64)}@${'b'.repeat(31)}.com`;
export const NICKNAME = '열글자까지쓰는닉네임';
export const TITLE = `${LONG_WORD} 를 붙인 제목 ${'가나다라 '.repeat(40)}`.slice(0, 200);
const CREATED_AT = '2026-10-27T09:00:00';

// 목록 항목의 키는 §4.3 의 목록 항목 줄이고, 상세는 거기에 `content`·`liked`·`attachments` 를 더한 것이다(§9.3·§9.6).

export const POST = {
  id: 1,
  title: TITLE,
  category: 'FREE',
  writerId: ME.accountId,
  writerNickname: NICKNAME,
  viewCount: 152,
  commentCount: 2,
  likeCount: 4,
  createdAt: CREATED_AT,
};

export const OTHER_POST = {
  id: 2,
  title: '짧은 글',
  category: 'QNA',
  writerId: OTHER_ID,
  writerNickname: '다른사람',
  viewCount: 0,
  commentCount: 0,
  likeCount: 0,
  createdAt: '2026-10-26T18:30:00',
};

/** 공지 — 관리자의 글이고 가장 최근 글이다. 전체 목록에도 들어 있다(§4.1). 제목에 띄어쓰기 없는 긴 낱말을 둔다. */
export const NOTICE_POST = {
  id: 3,
  title: `점검 안내 ${LONG_WORD}`,
  category: 'NOTICE',
  writerId: ADMIN.accountId,
  writerNickname: '관리자',
  viewCount: 40,
  commentCount: 0,
  likeCount: 1,
  createdAt: '2026-10-28T09:00:00',
};

/** §4.7. 이미지 응답은 JSON 봉투 없이 바이트로 보낸다. */
export const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
export const ATTACHMENT = {
  id: 7, originalFilename: '풍경.png', contentType: 'image/png', size: PNG.length, createdAt: CREATED_AT,
};
export const UPLOAD = 'POST /api/v1/posts/1/attachments';
export const IMAGE = 'GET /api/v1/attachments/7';
export const DELETE_IMAGE = 'DELETE /api/v1/attachments/7';

export const POST_DETAIL = {
  ...POST,
  content: `본문 첫 줄\n${LONG_WORD}\n${'본문을 채우는 문장입니다. '.repeat(20)}`,
  liked: false,
  attachments: [] as (typeof ATTACHMENT)[],
};

/** 요청의 `category` 쿼리(§4.1). 없으면 `null` 이다. */
export const categoryOf = (request: Request) => new URL(request.url()).searchParams.get('category');

/** 글 목록의 답 — `category` 가 있으면 그 카테고리의 글만 준다. 없으면 모든 카테고리이고 공지도 들어간다(§4.1). */
export const listOf =
  (posts: Array<{ category: string }>): Answer =>
  (request) => {
    const category = categoryOf(request);
    return ok(pageOf(category ? posts.filter((post) => post.category === category) : posts));
  };

/** 상세의 `liked` 는 토큰이 없으면 `null` 이다 — 키는 언제나 있다(§4.3). */
export const detailOf =
  (detail: typeof POST_DETAIL): Answer =>
  (request) =>
    ok({ ...detail, liked: request.headers().authorization ? detail.liked : null });

/** 좋아요를 누르는(`LIKE`)·취소하는(`UNLIKE`) 요청(§4.6) — 본문이 없다. 기본 답에 두지 않는다 — 누르는 테스트가 그 답을 정한다. */
export const LIKE = 'PUT /api/v1/posts/1/like';
export const UNLIKE = 'DELETE /api/v1/posts/1/like';
/** 좋아요의 응답 — 그 요청 뒤의 상태다. `PUT` 이면 `liked` 가 `true`, `DELETE` 면 `false` 다(§4.6). */
export const likeState = (liked: boolean, likeCount: number): Reply => ok({ liked, likeCount });

export const COMMENTS = [
  { id: 5, parentId: null, deleted: false, writerId: ME.accountId, writerNickname: NICKNAME,
    content: `내 댓글 ${LONG_WORD}`, createdAt: '2026-10-27T09:30:00', replies: [] },
  { id: 6, parentId: null, deleted: false, writerId: OTHER_ID, writerNickname: '다른사람',
    content: '짧은 댓글', createdAt: '2026-10-27T10:00:00', replies: [] },
];

export const ADD_COMMENT = 'POST /api/v1/posts/1/comments';
export const LIST_COMMENTS = 'GET /api/v1/posts/1/comments';
/** §4.5·§9.7 — 지운 부모, 그 아래의 답글, 활성 부모와 두 답글. */
const firstReply = {
  id: 8, parentId: 6, deleted: false, writerId: ME.accountId, writerNickname: NICKNAME,
  content: `먼저 쓴 답글 ${LONG_WORD}`, createdAt: '2026-10-27T10:15:00',
};
export const THREADS: Routes = {
  'GET /api/v1/posts/1': detailOf({ ...POST_DETAIL, commentCount: 4 }),
  [LIST_COMMENTS]: ok(pageOf([
    { ...COMMENTS[0], deleted: true, writerId: null, writerNickname: null, content: null,
      replies: [{ ...firstReply, id: 7, parentId: 5, content: '남은 답글', createdAt: '2026-10-27T10:10:00' }] },
    { ...COMMENTS[1], replies: [
      firstReply,
      { ...firstReply, id: 9, writerId: OTHER_ID, writerNickname: '다른사람', content: '나중에 쓴 답글', createdAt: '2026-10-27T10:20:00' },
    ] },
  ], 20)),
};

export const MY_PROFILE = { accountId: ME.accountId, nickname: NICKNAME };

/** 내 프로필이 탈퇴한 상태 — `GET /members/me` 는 프로필이 없을 때와 같은 404 `M001` 이고 공개 조회가 `deleted` 로 가른다(§3.1). */
export const MY_PROFILE_WITHDRAWN: Routes = {
  'GET /api/v1/members/me': fail('M001'),
  [`GET /api/v1/members/${ME.accountId}`]: ok({
    accountId: ME.accountId,
    nickname: '탈퇴한 회원',
    createdAt: '2026-10-01T09:00:00',
    deleted: true,
  }),
};

/**
 * 회원 목록(F-11)의 계정 한 페이지 — 키는 §2.5 의 표다(§9.12). 입력 제약 끝의 이메일(관리자), 프로필이 없는 계정, 탈퇴한 계정(프로필도
 * 탈퇴), 잠기고 인증하지 않은 계정이다 — 상태 칸의 배지 셋이 한 줄에 모인다.
 */
export const ACCOUNTS = [
  { id: ADMIN.accountId, email: EMAIL, role: 'ADMIN', deleted: false, createdAt: '2026-09-11T10:00:00', emailVerified: true, locked: false },
  { id: OTHER_ID, email: 'noprofile@example.com', role: 'USER', deleted: false, createdAt: '2026-10-02T10:00:00', emailVerified: true, locked: false },
  { id: WITHDRAWN_ID, email: 'gone@example.com', role: 'USER', deleted: true, createdAt: '2026-10-01T08:59:00', emailVerified: true, locked: true },
  { id: ME.accountId, email: 'locked@example.com', role: 'USER', deleted: false, createdAt: '2026-10-27T08:00:00', emailVerified: false, locked: true },
];

/** 일괄 조회가 아는 프로필 — `OTHER_ID` 는 프로필이 없다(가입 3단계 미완료). 탈퇴한 프로필은 공개 조회와 같은 모양이다(§3.1·§3.2). */
const PROFILES = [
  { accountId: ADMIN.accountId, nickname: '운영자', createdAt: '2026-09-11T10:05:00', deleted: false },
  { accountId: ME.accountId, nickname: NICKNAME, createdAt: '2026-10-27T08:05:00', deleted: false },
  { accountId: WITHDRAWN_ID, nickname: '탈퇴한 회원', createdAt: '2026-10-01T09:00:00', deleted: true },
];

/** 회원 목록의 두 조회(§2.5·§3.2). 쿼리는 키에 넣지 않는다. */
export const ACCOUNTS_LIST = 'GET /api/v1/accounts';
export const MEMBERS_BATCH = 'GET /api/v1/members';

/**
 * 일괄 조회의 답 — 요청의 `accountIds`(쉼표 목록이거나 같은 이름의 반복, §3.2)에 있는 프로필만 `accountId` 오름차순으로 준다. 없는 id 는
 * 뺀다. 비었으면 400 `C001` 이다.
 */
export const membersOf: Answer = (request) => {
  const ids = new URL(request.url())
    .searchParams.getAll('accountIds')
    .flatMap((value) => value.split(','))
    .filter((value) => value !== '')
    .map(Number);
  if (ids.length === 0) return fail('C001');
  return ok({ members: PROFILES.filter((p) => ids.includes(p.accountId)).sort((a, b) => a.accountId - b.accountId) });
};

/** 기본 답. 테스트가 `use` 로 덮는다. */
const BASE: Routes = {
  'GET /api/v1/posts': listOf([NOTICE_POST, POST, OTHER_POST]),
  'GET /api/v1/posts/me': ok(pageOf([POST])),
  'GET /api/v1/posts/1': detailOf(POST_DETAIL),
  [LIST_COMMENTS]: ok(pageOf(COMMENTS, 20)),
  'GET /api/v1/members/me': ok(MY_PROFILE),
  'GET /api/v1/accounts/me': ok({ email: EMAIL, createdAt: '2026-10-27T08:00:00' }),
  [`GET /api/v1/members/${ME.accountId}`]: ok({ ...MY_PROFILE, createdAt: '2026-10-27T08:05:00', deleted: false }),
  // 탈퇴한 프로필도 200 이고 닉네임은 "탈퇴한 회원" 이다(§3.1).
  [ACCOUNTS_LIST]: ok(pageOf(ACCOUNTS, 20)),
  [MEMBERS_BATCH]: membersOf,
  [`GET /api/v1/members/${WITHDRAWN_ID}`]: ok({
    accountId: WITHDRAWN_ID,
    nickname: '탈퇴한 회원',
    createdAt: '2026-10-01T09:00:00',
    deleted: true,
  }),
};

/** Refresh Token 을 두는 영속 키 — src/stores/authStore.ts 의 `REFRESH_TOKEN_KEY` 다. */
const REFRESH_TOKEN_KEY = 'sp-auth';

export interface Sent {
  key: string;
  body: unknown;
}

export class ApiStub {
  /** 화면이 보낸 요청 — 순서대로. */
  readonly sent: Sent[] = [];
  /** 표에 없는 요청. 끊고 여기 남긴다 — 테스트가 끝날 때 비어 있어야 한다(e2e/fixtures.ts). */
  readonly unexpected: string[] = [];
  private readonly routes: Routes = { ...BASE };
  private readonly page: Page;
  private readonly origin: string;

  private constructor(page: Page, origin: string) {
    this.page = page;
    this.origin = origin;
  }

  static async start(page: Page, baseURL: string): Promise<ApiStub> {
    const stub = new ApiStub(page, new URL(baseURL).origin);
    await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
      const request = route.request();
      const key = `${request.method()} ${new URL(request.url()).pathname}`;
      const multipart = request.headers()['content-type']?.startsWith('multipart/form-data');
      const body = multipart ? request.postDataBuffer() : request.postData();
      stub.sent.push({ key, body: typeof body === 'string' && body ? JSON.parse(body) : body });
      const answer = stub.routes[key];
      if (!answer) {
        stub.unexpected.push(key);
        await route.abort();
        return;
      }
      const reply = typeof answer === 'function' ? await answer(request) : answer;
      if (Buffer.isBuffer(reply.body)) {
        await route.fulfill({ status: reply.status, contentType: 'image/png', body: reply.body });
        return;
      }
      await route.fulfill({
        status: reply.status,
        headers: { 'Access-Control-Allow-Origin': stub.origin, ...reply.headers },
        contentType: 'application/json',
        body: reply.body === undefined ? '' : JSON.stringify(reply.body),
      });
    });
    return stub;
  }

  /** 답을 더하거나 덮는다. */
  use(routes: Routes): void {
    Object.assign(this.routes, routes);
  }

  /**
   * 로그인한 상태로 연다 — 새로고침과 같은 길이다. Refresh Token 을 영속 키에 두면 화면이 재발급으로 세션을 되살린다
   * (src/lib/api/client.ts 의 `restoreSession`). 문서가 열릴 때마다 다시 둔다. 화면을 열기 전에 부른다.
   */
  async login(who: Who = ME): Promise<void> {
    await this.page.addInitScript(
      ([origin, key]) => {
        if (location.origin === origin) sessionStorage.setItem(key, 'refresh-token-before-reload');
      },
      [this.origin, REFRESH_TOKEN_KEY] as const,
    );
    this.use({ 'POST /api/v1/auth/reissue': () => ok(tokens(who)) });
  }

  /** 보낸 요청의 키만 — 순서를 볼 때 쓴다. */
  keys(): string[] {
    return this.sent.map((s) => s.key);
  }
}
