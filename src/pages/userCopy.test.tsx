import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AxiosError, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ERROR_SENTENCES, MY_PROFILE, NO_RESPONSE, UNEXPECTED, WITHDRAWN_PROFILE } from '@/lib/api/errorCodes';
import { internalCopyIn, visibleCopy } from '@/test/internalCopy';
import { plainEndingsIn } from '@/test/plainEnding';
import indexHtml from '../../index.html?raw';

/**
 * 사용자에게 보이는 문구와 오류 표시 (sp-docs/plan/phase2.md §7.2 F-03).
 *
 * 화면은 **프로덕션 모드**로 그린다 — 개발 빌드에서만 그리는 것(CLAUDE.md)은 이 항목의 대상이 아니다. 흉내는
 * src/lib/devOnly.test.tsx 와 같다. 요청은 axios 의 기본 어댑터로 받는다 — 재발급은 재시도 인터셉터가 없는
 * 별도 인스턴스로 나가므로 인스턴스가 만들어지기 전에 기본값을 바꾼다(src/stores/authStore.test.tsx 와 같다).
 */

const EXP = Math.floor(Date.now() / 1000) + 1800;

interface Who {
  sub: number;
  role: 'USER' | 'ADMIN';
}
const ME: Who = { sub: 7, role: 'USER' };
const ADMIN: Who = { sub: 1, role: 'ADMIN' };

/** 서명은 검증하지 않으므로(lib/jwt.ts) payload 만 맞으면 된다. */
const tokenOf = (who: Who) =>
  [
    btoa(JSON.stringify({ alg: 'RS256' })),
    btoa(JSON.stringify({ sub: String(who.sub), role: who.role, exp: EXP })),
    'signature',
  ].join('.');

/** `headers` 는 응답 헤더다 — 요청 수 제한의 `Retry-After` 를 싣는다(F-10). */
type Reply = { status: number; body: unknown; headers?: Record<string, string> } | 'no-response';
type Routes = Record<string, (config: InternalAxiosRequestConfig) => Reply | Promise<Reply>>;
type FieldErrors = Array<{ field: string; message: string }>;

/** 서버가 코드마다 내는 메시지 (sp-docs/api-contract.md §8). 화면이 무엇을 대신 보여주는지 보려고 그대로 싣는다. */
const SERVER_MESSAGE: Record<string, string> = {
  C001: '잘못된 입력값입니다.',
  C004: '요청한 리소스를 찾을 수 없습니다.',
  C005: '서버 내부 오류가 발생했습니다.',
  C008: '요청 크기가 허용 한도를 넘었습니다.',
  C009: '요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.',
  A001: '인증이 필요합니다.',
  A002: '유효하지 않은 토큰입니다.',
  A003: '만료된 토큰입니다.',
  A004: '권한이 없습니다.',
  M001: '프로필을 찾을 수 없습니다.',
  M007: '탈퇴한 프로필입니다.',
  P001: '게시글을 찾을 수 없습니다.',
  P002: '게시글에 대한 권한이 없습니다.',
  AT002: '허용하지 않는 파일 형식입니다.',
  AT003: '게시글당 첨부 파일 수를 넘었습니다.',
  P003: '공지를 작성하거나 변경할 권한이 없습니다.',
  CM001: '댓글을 찾을 수 없습니다.',
  CM002: '댓글에 대한 권한이 없습니다.',
  CM003: '답글에는 답글을 달 수 없습니다.',
  S001: '일시적으로 서비스 연동에 실패했습니다.',
  S002: '활성 프로필이 필요합니다.',
  AU003: '이메일 또는 비밀번호가 일치하지 않습니다.',
  AU004: '현재 비밀번호가 일치하지 않습니다.',
  AU005: '로그인 시도가 많아 잠시 로그인할 수 없습니다.',
  AU006: '이메일 인증이 필요합니다.',
  AU007: '링크가 유효하지 않거나 만료되었습니다.',
};

const ok = (data: unknown): Reply => ({ status: 200, body: { success: true, data, error: null } });
const NO_CONTENT: Reply = { status: 204, body: '' };
const fail = (status: number, code: string, fieldErrors: FieldErrors = [], message = SERVER_MESSAGE[code]): Reply => ({
  status,
  body: { success: false, data: null, error: { code, message, fieldErrors } },
});
/** 요청 수 제한 — `Retry-After` 는 상태마다 붙인다. */
const TOO_MANY = fail(429, 'C009') as { status: number; body: unknown };

const PROFILE = { accountId: 7, nickname: '테스트닉' };
const ACCOUNT = { email: 'user@example.com', createdAt: '2026-10-27T10:00:00' };
/** 목록 항목 — 키는 api-contract.md §4.3 의 목록 항목 줄이다(§9.3). */
const POST = {
  id: 1,
  title: '첫 글',
  category: 'FREE',
  writerId: 7,
  writerNickname: '테스트닉',
  viewCount: 3,
  commentCount: 1,
  likeCount: 2,
  createdAt: '2026-10-27T09:00:00',
};
/** 상세 — 목록 항목의 키에 `content`·`liked`·`attachments` 를 더한 것(§4.3·§9.6). `liked` 는 토큰이 없으면 `null` 이다. */
const POST_DETAIL = { ...POST, content: '본문입니다', liked: false, attachments: [] };
const ATTACHMENT = {
  id: 7, originalFilename: '풍경.png', contentType: 'image/png', size: 10, createdAt: POST.createdAt,
};
const UPLOAD = 'POST /api/v1/posts/1/attachments';
const DETAIL = 'GET /api/v1/posts/1';
const IMAGE_DELETE = 'DELETE /api/v1/attachments/7';
const GALLERY: Routes = { 'GET /api/v1/posts/1': () => ok({ ...POST_DETAIL, attachments: [ATTACHMENT] }) };
const created = (data: unknown): Reply => ({ status: 201, body: { success: true, data, error: null } });
/** 공지 — 관리자의 글이다. 전체 목록에 들고 최근 공지 영역에도 보인다(F-12). */
const NOTICE = {
  id: 2,
  title: '점검 안내',
  category: 'NOTICE',
  writerId: 1,
  writerNickname: '관리자',
  viewCount: 10,
  commentCount: 0,
  likeCount: 0,
  createdAt: '2026-10-28T09:00:00',
};
const COMMENT = {
  id: 5, parentId: null, deleted: false, writerId: 7, writerNickname: '테스트닉',
  content: '첫 댓글', createdAt: '2026-10-27T09:30:00', replies: [],
};
// §4.5 — 최상위는 두 자리, 활성 댓글은 답글을 포함해 넷이다.
const MY_REPLY = {
  id: 6, parentId: 5, deleted: false, writerId: 7, writerNickname: '테스트닉',
  content: '먼저 단 답글', createdAt: '2026-10-27T09:31:00',
};
const OTHER_REPLY = { ...MY_REPLY, id: 7, writerId: 9, writerNickname: '이웃', content: '다음 답글', createdAt: '2026-10-27T09:32:00' };
const THREADS: Routes = {
  'GET /api/v1/posts/1': () => ok({ ...POST_DETAIL, commentCount: 4 }),
  'GET /api/v1/posts/1/comments': () => ok({
    ...pageOf([
      { ...COMMENT, replies: [MY_REPLY, OTHER_REPLY] },
      { ...COMMENT, id: 8, deleted: true, writerId: null, writerNickname: null, content: null,
        replies: [{ ...OTHER_REPLY, id: 9, parentId: 8, content: '남은 답글' }] },
    ]),
    size: 20,
  }),
};
const pageOf = (content: unknown[]) => ({
  content,
  page: 0,
  size: 10,
  totalElements: content.length,
  totalPages: 1,
  first: true,
  last: true,
});

/**
 * 회원 목록(F-11)의 한 페이지 — 프로필이 있는 계정, 없는 계정, 탈퇴한 계정(프로필도 탈퇴), 잠긴 계정, 미인증 계정이다. 키는
 * sp-docs/api-contract.md §2.5 의 표다(§9.12).
 */
const ADMIN_ACCOUNTS = [
  { id: 1, email: 'admin@example.com', role: 'ADMIN', deleted: false, createdAt: '2026-09-11T10:00:00', emailVerified: true, locked: false },
  { id: 2, email: 'noprofile@example.com', role: 'USER', deleted: false, createdAt: '2026-10-02T10:00:00', emailVerified: true, locked: false },
  { id: 3, email: 'gone@example.com', role: 'USER', deleted: true, createdAt: '2026-10-01T08:59:00', emailVerified: true, locked: false },
  { id: 4, email: 'locked@example.com', role: 'USER', deleted: false, createdAt: '2026-10-03T10:00:00', emailVerified: true, locked: true },
  { id: 5, email: 'unverified@example.com', role: 'USER', deleted: false, createdAt: '2026-10-04T10:00:00', emailVerified: false, locked: false },
];
/** 그 페이지의 일괄 조회 — 2 는 프로필이 없어 빠진다(§3.2). */
const ADMIN_MEMBERS = [
  { accountId: 1, nickname: '관리자닉', createdAt: '2026-09-11T10:05:00', deleted: false },
  { accountId: 3, nickname: '탈퇴한 회원', createdAt: '2026-10-01T09:00:00', deleted: true },
  { accountId: 4, nickname: '잠긴닉', createdAt: '2026-10-03T10:05:00', deleted: false },
  { accountId: 5, nickname: '미인증닉', createdAt: '2026-10-04T10:05:00', deleted: false },
];

const BASE: Routes = {
  'GET /api/v1/members/me': () => ok(PROFILE),
  'GET /api/v1/accounts/me': () => ok(ACCOUNT),
  'GET /api/v1/posts': () => ok(pageOf([NOTICE, POST])),
  'GET /api/v1/posts?category=NOTICE': () => ok(pageOf([NOTICE])),
  'GET /api/v1/posts/me': () => ok(pageOf([POST])),
  'GET /api/v1/posts/1': (config) => ok({ ...POST_DETAIL, liked: config.headers?.Authorization ? POST_DETAIL.liked : null }),
  'GET /api/v1/posts/1/comments': () => ok({ ...pageOf([COMMENT]), size: 20 }),
  'GET /api/v1/members/7': () => ok({ ...PROFILE, createdAt: '2026-10-27T09:00:00', deleted: false }),
  'GET /api/v1/accounts': () => ok({ ...pageOf(ADMIN_ACCOUNTS), size: 20 }),
  'GET /api/v1/members': () => ok({ members: ADMIN_MEMBERS }),
  'GET /api/v1/members/13': () =>
    ok({ accountId: 13, nickname: '탈퇴한 회원', createdAt: '2026-10-01T09:00:00', deleted: true }),
};

/** 프로필 등록 전의 계정 — `GET /members/me` 가 404 `M001` 이다(api-contract.md §3). */
const NO_PROFILE: Routes = { 'GET /api/v1/members/me': () => fail(404, 'M001') };

/**
 * 탈퇴한 프로필의 계정 — `GET /members/me` 는 프로필이 없을 때와 같은 404 `M001` 이고, 가르는 것은 공개 조회의 `deleted` 다
 * (api-contract.md §3.1).
 */
const WITHDRAWN_PROFILE_ROUTES: Routes = {
  ...NO_PROFILE,
  'GET /api/v1/members/7': () =>
    ok({ accountId: 7, nickname: '탈퇴한 회원', createdAt: '2026-10-01T09:00:00', deleted: true }),
};

let routes: Routes = {};
const requests: string[] = [];

/**
 * `METHOD 경로`. 쿼리의 `category` 만 붙인다(`GET /api/v1/posts?category=NOTICE`) — 글 목록 화면은 최근 공지를 같은 경로로 따로 묻는다
 * (F-12). 붙이지 않으면 목록의 답을 덮는 상태가 그 영역의 답까지 덮는다.
 */
function keyOf(config: InternalAxiosRequestConfig) {
  const key = `${config.method?.toUpperCase()} ${config.url}`;
  const category = (config.params as { category?: string } | undefined)?.category;
  return category ? `${key}?category=${category}` : key;
}

async function adapter(config: InternalAxiosRequestConfig): Promise<AxiosResponse> {
  const key = keyOf(config);
  requests.push(key);
  const handler = routes[key];
  if (!handler) throw new Error(`스텁에 없는 요청: ${key}`);
  const reply = await handler(config);
  // 응답이 없는 실패 — axios 가 연결 거부·CORS 거부에 내는 모양이다(`response` 가 없다).
  if (reply === 'no-response') throw new AxiosError('Network Error', AxiosError.ERR_NETWORK, config, {});
  const response = {
    data: reply.body,
    status: reply.status,
    statusText: '',
    headers: reply.headers ?? {},
    config,
  } as AxiosResponse;
  if (reply.status >= 400) {
    throw new AxiosError(`status ${reply.status}`, AxiosError.ERR_BAD_REQUEST, config, null, response);
  }
  return response;
}

let restoreAdapter: (() => void) | null = null;
let disposeRouter: (() => void) | null = null;

/** 프로덕션 모드로 모듈을 새로 읽고 그린다. 라우터는 모듈을 읽을 때 주소창을 읽으므로 경로를 먼저 둔다. */
async function renderApp(
  path: string,
  { as, extra = {}, strict = false }: { as?: Who; extra?: Routes; strict?: boolean } = {},
) {
  routes = { ...BASE, ...extra };
  vi.stubEnv('DEV', false);
  vi.stubEnv('PROD', true);
  vi.resetModules();
  window.history.replaceState(null, '', path);
  const { default: axios } = await import('axios');
  const original = axios.defaults.adapter;
  restoreAdapter ??= () => {
    axios.defaults.adapter = original;
  };
  axios.defaults.adapter = adapter as never;
  const { useAuthStore } = await import('@/stores/authStore');
  if (as) {
    useAuthStore.getState().setTokens({
      grantType: 'Bearer',
      accessToken: tokenOf(as),
      refreshToken: 'RT-1',
      accessTokenExpiresIn: 1800,
    });
  }
  const { router } = await import('@/router');
  disposeRouter = () => router.dispose();
  const { App } = await import('@/App');
  // main.tsx 처럼 StrictMode 로 그리면 효과가 두 번 돈다 — 한 번만 보이고 지우는 표시가 그래도 남는지 본다.
  render(
    strict ? (
      <StrictMode>
        <App />
      </StrictMode>
    ) : (
      <App />
    ),
  );
}

/** 앞 페이지에서 로그인해 둔다. 새로 읽은 모듈에는 영속 저장소(Refresh Token)만 남는다 — 새로고침이다. */
async function loggedInOnPreviousPage() {
  vi.resetModules();
  const { useAuthStore } = await import('@/stores/authStore');
  useAuthStore.getState().setTokens({
    grantType: 'Bearer',
    accessToken: tokenOf(ME),
    refreshToken: 'RT-0',
    accessTokenExpiresIn: 1800,
  });
}

/** 머리글 — 문서의 첫 `header` 다. 패널 제목도 `header` 지만 본문 안에 있어 뒤에 온다. */
const banner = () => document.querySelector('header')!;
const main = () => document.querySelector('main')!;

/** 없다는 단언은 화면이 다 그려진 뒤에 한다. 그리기 전이면 무엇이든 없다. */
const until = (texts: string[], el: () => Element = () => document.body) =>
  waitFor(() => {
    for (const text of texts) expect(el()).toHaveTextContent(text);
  });

/** 오류 상자가 그려질 때까지. 문구가 아니라 상자의 모양으로 기다린다 — 문구는 이 항목이 바꾸는 것이다. */
const errorShown = () => waitFor(() => expect(document.querySelector('.bg-danger-50')).not.toBeNull());

const type = (el: Element, value: string) => fireEvent.change(el, { target: { value } });
const section = (heading: RegExp) => screen.getByRole('heading', { name: heading }).closest('section')!;
const commentItem = () => screen.getByText(COMMENT.content).closest('li')!;
const commentDraft = () => screen.getByPlaceholderText(/^댓글/);
const openReply = async () => {
  await until([COMMENT.content], main);
  fireEvent.click(within(commentItem()).getByRole('button', { name: '답글 쓰기' }));
  return screen.findByRole('textbox', { name: '답글' });
};
const likeButton = () => within(main()).getByRole('button', { name: /^좋아요 \d+$/ });

const hits = () => internalCopyIn(visibleCopy(document.body));
const plainEndings = () => plainEndingsIn(visibleCopy(document.body));
const codeShown = (code: string) => document.querySelector<HTMLElement>(`[data-error-code="${code}"]`);

beforeEach(() => {
  sessionStorage.clear();
  requests.length = 0;
});

afterEach(() => {
  cleanup();
  disposeRouter?.();
  disposeRouter = null;
  restoreAdapter?.();
  restoreAdapter = null;
  vi.unstubAllEnvs();
  sessionStorage.clear();
  window.history.replaceState(null, '', '/');
});

/* ───────── 가입·탈퇴로 가는 조작 ───────── */

/** 계정 정보를 낸다 — 계정을 만든 화면은 로그인하지 않고 메일 안내를 그린다(F-08). */
function submitAccount() {
  type(screen.getByLabelText(/^이메일/), 'new@example.com');
  type(screen.getByLabelText(/^비밀번호/), 'Passw0rd!');
  fireEvent.submit(main().querySelector('form')!);
}

/** 마이페이지의 탈퇴 칸에서 비밀번호를 내고 탈퇴를 누른다. */
async function submitWithdrawal() {
  await until([ACCOUNT.email], main);
  const panel = section(/^탈퇴/);
  type(within(panel).getByLabelText(/^현재 비밀번호/), 'Passw0rd!');
  fireEvent.submit(panel.querySelector('form')!);
}

const WITHDRAWN_BOTH: Routes = {
  'DELETE /api/v1/accounts/me': () => NO_CONTENT,
  'DELETE /api/v1/members/me': () => NO_CONTENT,
};

const SIGNUP_ROUTES: Routes = {
  'POST /api/v1/accounts': () => ({
    status: 201,
    body: { success: true, data: { accountId: 7, email: 'new@example.com' }, error: null },
  }),
};

/** 메일의 링크가 여는 주소 — 토큰은 fragment 에 있다(sp-docs/requirements/member.md §11.5). */
const VERIFY_LINK = '/verify-email#token=Zm9v-YmFy_link';
const CONFIRM = 'POST /api/v1/accounts/email-verification/confirm';
const RESEND = 'POST /api/v1/accounts/email-verification';
const ACCEPTED: Reply = { status: 202, body: { success: true, data: null, error: null } };
/** 인증 화면의 확인 버튼을 누른다 — 링크를 연 것만으로는 확인하지 않는다. */
async function pressVerify() {
  fireEvent.click(await within(main()).findByRole('button', { name: '이메일 인증하기' }));
}

/** 재설정 메일의 링크가 여는 주소 — 토큰은 fragment 에 있다(sp-docs/requirements/member.md §11.5). */
const RESET_LINK = '/reset-password#token=Zm9v-YmFy_link';
const REQUEST_RESET = 'POST /api/v1/accounts/password-reset';
const CONFIRM_RESET = 'POST /api/v1/accounts/password-reset/confirm';
/** 재설정 화면에서 새 비밀번호를 넣고 낸다 — 링크를 연 것만으로는 보내지 않는다. */
async function submitNewPassword() {
  type(await within(main()).findByLabelText(/^새 비밀번호/), 'NewPassw0rd!');
  fireEvent.submit(main().querySelector('form')!);
}

/* ───────── 화면마다 보이는 문구 ───────── */

const imageFile = (name: string, size = 10) => new File([new Uint8Array(size)], name, { type: 'image/png' });
const resultList = () => screen.getByRole('list', { name: '첨부 결과' });
async function sendFiles(...files: File[]) {
  const input = await screen.findByLabelText(/^이미지 첨부/);
  fireEvent.change(input, { target: { files } });
  fireEvent.submit(input.closest('form')!);
}

interface CopyState {
  name: string;
  path: string;
  as?: Who;
  extra?: Routes;
  /** 그 상태로 가는 조작과, 그 상태가 다 그려졌는지의 확인. */
  ready: () => Promise<unknown>;
}

const COPY_STATES: CopyState[] = [
  {
    name: '이미지 첨부 — 일부만 실패한 새 글',
    path: '/posts/new',
    as: ME,
    extra: {
      'POST /api/v1/posts': () => created(POST_DETAIL),
      [UPLOAD]: ({ data }) => (data.get('file').name === '실패.png' ? fail(400, 'AT002') : created(ATTACHMENT)),
    },
    ready: async () => {
      await sendFiles(imageFile('풍경.png'), imageFile('실패.png'));
      await until(['게시글이 등록되었습니다', '첨부 완료', 'AT002', '게시글 보기'], main);
    },
  },
  {
    name: '이미지 첨부 — 표시 실패, 삭제 권한과 파일 크기 안내',
    path: '/posts/1',
    as: ME,
    extra: { ...GALLERY, [IMAGE_DELETE]: () => fail(403, 'P002'), [UPLOAD]: () => fail(413, 'C008') },
    ready: async () => {
      fireEvent.error(await screen.findByAltText('풍경.png'));
      fireEvent.click(screen.getByRole('button', { name: '풍경.png 첨부 삭제' }));
      await until(['P002', '이미지를 불러오지 못했습니다.'], main);
      await sendFiles(imageFile('사진.png'));
      await until(['C008', '촬영 위치'], main);
    },
  },
  // 목록은 최근 공지 영역과 공지 배지를 함께 그린다(F-12).
  { name: '목록 — 비로그인', path: '/posts', ready: () => until([POST.title, '최근 공지']) },
  {
    name: '목록 — 로그인',
    path: '/posts',
    as: ME,
    ready: () => Promise.all([until([POST.title, '최근 공지']), until(['테스트닉'], banner)]),
  },
  {
    name: '목록 — 카테고리 탭을 고름',
    path: '/posts',
    extra: { 'GET /api/v1/posts?category=QNA': () => ok(pageOf([{ ...POST, id: 3, title: '질문 글', category: 'QNA' }])) },
    ready: async () => {
      await until([POST.title], main);
      fireEvent.click(within(screen.getByRole('group', { name: '카테고리' })).getByRole('button', { name: '질문' }));
      await until(['질문 글'], main);
    },
  },
  {
    name: '목록 — 최근 공지를 받지 못함',
    path: '/posts',
    extra: { 'GET /api/v1/posts?category=NOTICE': () => fail(500, 'C005') },
    ready: () => Promise.all([until([POST.title, '최근 공지'], main), errorShown()]),
  },
  {
    name: '내 글',
    path: '/posts/mine',
    as: ME,
    ready: () => Promise.all([until([POST.title], main), until(['테스트닉'], banner)]),
  },
  {
    name: '글 상세 — 내 글과 내 댓글',
    path: '/posts/1',
    as: ME,
    ready: () => Promise.all([until([POST_DETAIL.content, COMMENT.content]), until(['테스트닉'], banner)]),
  },
  {
    name: '글 상세 — 관리자가 남의 글을 볼 때',
    path: '/posts/1',
    as: ADMIN,
    extra: { 'GET /api/v1/members/me': () => ok({ accountId: 1, nickname: '관리자' }) },
    ready: () => Promise.all([until([POST_DETAIL.content, COMMENT.content]), until(['관리자'], banner)]),
  },
  {
    name: '글 상세 — 비로그인',
    path: '/posts/1',
    ready: () => until([POST_DETAIL.content, COMMENT.content, '댓글을 쓰려면', '좋아요를 누르려면']),
  },
  {
    name: '글 상세 — 좋아요를 누름',
    path: '/posts/1',
    as: ME,
    extra: { 'PUT /api/v1/posts/1/like': () => ok({ liked: true, likeCount: POST_DETAIL.likeCount + 1 }) },
    ready: async () => {
      await until([COMMENT.content]);
      fireEvent.click(likeButton());
      await waitFor(() => expect(likeButton()).toHaveAttribute('aria-pressed', 'true'));
    },
  },
  {
    name: '글 상세 — 좋아요 실패',
    path: '/posts/1',
    as: ME,
    extra: { 'PUT /api/v1/posts/1/like': () => fail(404, 'P001') },
    ready: async () => {
      await until([COMMENT.content]);
      fireEvent.click(likeButton());
      await errorShown();
    },
  },
  {
    name: '글 상세 — 댓글 수정 중',
    path: '/posts/1',
    as: ME,
    ready: async () => {
      await until([COMMENT.content]);
      fireEvent.click(within(commentItem()).getByRole('button', { name: '수정' }));
      await screen.findByRole('button', { name: '저장' });
    },
  },
  {
    name: '글 상세 — 답글 작성 중과 삭제된 댓글',
    path: '/posts/1',
    as: ME,
    extra: THREADS,
    ready: async () => {
      await openReply();
      await until(['삭제된 댓글입니다', '남은 답글', '답글 등록'], main);
    },
  },
  {
    name: '글 상세 — 답글 수정 중',
    path: '/posts/1',
    as: ME,
    extra: THREADS,
    ready: async () => {
      const item = (await screen.findByText(MY_REPLY.content)).closest('li')!;
      fireEvent.click(within(item).getByRole('button', { name: '수정' }));
      await screen.findByRole('textbox', { name: '답글 수정' });
    },
  },
  {
    name: '글 상세 — 답글 등록 전 부모가 삭제됨',
    path: '/posts/1',
    as: ME,
    extra: { 'POST /api/v1/posts/1/comments': () => fail(404, 'CM001') },
    ready: async () => {
      const input = await openReply();
      type(input, '새 답글');
      fireEvent.submit(input.closest('form')!);
      await errorShown();
    },
  },
  {
    name: '글 상세 — 댓글 작성 실패',
    path: '/posts/1',
    as: ME,
    extra: { 'POST /api/v1/posts/1/comments': () => fail(403, 'S002') },
    ready: async () => {
      await until([COMMENT.content]);
      type(commentDraft(), '새 댓글');
      fireEvent.submit(commentDraft().closest('form')!);
      await errorShown();
    },
  },
  {
    name: '글 상세 — 댓글 수정 입력 오류',
    path: '/posts/1',
    as: ME,
    extra: {
      'PUT /api/v1/comments/5': () => fail(400, 'C001', [{ field: 'content', message: '댓글은 1~500자여야 합니다.' }]),
    },
    ready: async () => {
      await until([COMMENT.content]);
      fireEvent.click(within(commentItem()).getByRole('button', { name: '수정' }));
      fireEvent.click(await screen.findByRole('button', { name: '저장' }));
      await errorShown();
    },
  },
  {
    name: '글 상세 — 댓글 삭제 실패',
    path: '/posts/1',
    as: ME,
    extra: { 'DELETE /api/v1/comments/5': () => fail(403, 'CM002') },
    ready: async () => {
      await until([COMMENT.content]);
      fireEvent.click(within(commentItem()).getByRole('button', { name: '삭제' }));
      await errorShown();
    },
  },
  { name: '글쓰기', path: '/posts/new', as: ME, ready: () => until(['새 글', '테스트닉']) },
  {
    // 공지 선택지는 ADMIN 에게만 그린다(F-12).
    name: '글쓰기 — 관리자',
    path: '/posts/new',
    as: ADMIN,
    extra: { 'GET /api/v1/members/me': () => ok({ accountId: 1, nickname: '관리자' }) },
    ready: () => until(['새 글', '공지', '관리자']),
  },
  {
    name: '글쓰기 — 공지 권한 없음',
    path: '/posts/new',
    as: ADMIN,
    extra: {
      'GET /api/v1/members/me': () => ok({ accountId: 1, nickname: '관리자' }),
      'POST /api/v1/posts': () => fail(403, 'P003'),
    },
    ready: async () => {
      await until(['새 글']);
      type(screen.getByLabelText('카테고리'), 'NOTICE');
      fireEvent.submit(main().querySelector('form')!);
      await errorShown();
      await until([ERROR_SENTENCES.P003.text], main);
    },
  },
  {
    name: '글쓰기 — 입력 오류',
    path: '/posts/new',
    as: ME,
    extra: {
      'POST /api/v1/posts': () =>
        fail(400, 'C001', [
          { field: 'title', message: '제목은 1~200자여야 합니다.' },
          { field: 'content', message: '본문은 1~10000자여야 합니다.' },
        ]),
    },
    ready: async () => {
      await until(['새 글']);
      fireEvent.submit(main().querySelector('form')!);
      await until(['제목은 1~200자여야 합니다.']);
    },
  },
  {
    name: '글쓰기 — 연동 실패',
    path: '/posts/new',
    as: ME,
    extra: { 'POST /api/v1/posts': () => fail(503, 'S001') },
    ready: async () => {
      await until(['새 글']);
      fireEvent.submit(main().querySelector('form')!);
      await errorShown();
    },
  },
  {
    name: '글 수정',
    path: '/posts/1/edit',
    as: ME,
    ready: () => waitFor(() => expect(screen.getByDisplayValue(POST.title)).toBeInTheDocument()),
  },
  {
    name: '마이페이지',
    path: '/me',
    as: ME,
    ready: () => Promise.all([until([ACCOUNT.email, '테스트닉'], main), until(['테스트닉'], banner)]),
  },
  {
    name: '마이페이지 — 프로필 없음',
    path: '/me',
    as: ME,
    extra: NO_PROFILE,
    ready: () =>
      Promise.all([
        until([ACCOUNT.email], main),
        waitFor(() => expect(within(main()).getByRole('link', { name: /프로필 등록/ })).toBeInTheDocument()),
        waitFor(() => expect(within(banner()).getByRole('link', { name: /프로필/ })).toBeInTheDocument()),
      ]),
  },
  {
    name: '마이페이지 — 비밀번호 변경 입력 오류',
    path: '/me',
    as: ME,
    extra: {
      'PATCH /api/v1/accounts/me/password': () =>
        fail(400, 'C001', [{ field: 'newPassword', message: '비밀번호는 8~20자의 영문, 숫자, 특수문자 조합이어야 합니다.' }]),
    },
    ready: async () => {
      await until([ACCOUNT.email], main);
      fireEvent.submit(section(/^비밀번호 변경/).querySelector('form')!);
      await errorShown();
    },
  },
  {
    name: '마이페이지 — 탈퇴, 비밀번호가 틀림',
    path: '/me',
    as: ME,
    extra: { 'DELETE /api/v1/accounts/me': () => fail(400, 'AU004') },
    ready: async () => {
      await submitWithdrawal();
      await errorShown();
    },
  },
  {
    name: '마이페이지 — 탈퇴, 프로필 탈퇴를 마치지 못함',
    path: '/me',
    as: ME,
    extra: { ...WITHDRAWN_BOTH, 'DELETE /api/v1/members/me': () => fail(500, 'C005') },
    ready: async () => {
      await submitWithdrawal();
      await screen.findByRole('button', { name: '다시 시도' });
      await errorShown();
    },
  },
  {
    name: '로그인 — 탈퇴를 마침',
    path: '/me',
    as: ME,
    extra: WITHDRAWN_BOTH,
    ready: async () => {
      await submitWithdrawal();
      await until(['탈퇴했습니다.', '계정이 없으면'], main);
    },
  },
  {
    name: '로그인 — 탈퇴를 마치지 못하고 로그인 상태가 끝남',
    path: '/me',
    as: ME,
    extra: {
      ...WITHDRAWN_BOTH,
      'DELETE /api/v1/members/me': () => fail(401, 'A003'),
      'POST /api/v1/auth/reissue': () => fail(401, 'A002'),
    },
    ready: async () => {
      await submitWithdrawal();
      await until(['다시 시도할 수 없습니다.', '계정이 없으면'], main);
      await errorShown();
    },
  },
  {
    name: '마이페이지 — 닉네임 수정 완료',
    path: '/me',
    as: ME,
    extra: { 'PATCH /api/v1/members/me': () => ok({ accountId: 7, nickname: '새닉' }) },
    ready: async () => {
      await until([ACCOUNT.email], main);
      type(screen.getByLabelText(/^새 닉네임/), '새닉');
      fireEvent.submit(screen.getByLabelText(/^새 닉네임/).closest('form')!);
      await until(['닉네임 수정 완료'], main);
    },
  },
  {
    name: '글 상세 — 글을 받지 못함',
    path: '/posts/1',
    extra: { 'GET /api/v1/posts/1': () => fail(404, 'P001') },
    ready: () => Promise.all([errorShown(), until(['목록으로'], main)]),
  },
  {
    name: '작성자 프로필',
    path: '/members/7',
    ready: () => until(['테스트닉', '2026-10-27 09:00:00']),
  },
  { name: '작성자 프로필 — 탈퇴한 회원', path: '/members/13', ready: () => until(['탈퇴한 회원']) },
  {
    name: '작성자 프로필 — 프로필 없음',
    path: '/members/99',
    extra: { 'GET /api/v1/members/99': () => fail(404, 'M001') },
    ready: errorShown,
  },
  { name: '로그인', path: '/login', ready: () => until(['계정이 없으면', '비밀번호를 잊었다면']) },
  {
    name: '로그인 — 실패',
    path: '/login',
    extra: { 'POST /api/v1/auth/login': () => fail(401, 'AU003') },
    ready: async () => {
      fireEvent.submit(main().querySelector('form')!);
      await errorShown();
    },
  },
  {
    name: '가입 — 계정 단계, 쓸 수 있는 이메일',
    path: '/signup',
    extra: { 'GET /api/v1/accounts/check-email': () => ok({ available: true }) },
    ready: async () => {
      type(screen.getByLabelText(/^이메일/), 'new@example.com');
      fireEvent.click(screen.getByRole('button', { name: '중복 확인' }));
      await until(['쓸 수 있는 이메일입니다']);
    },
  },
  {
    name: '가입 — 계정 단계, 이미 쓰이는 이메일',
    path: '/signup',
    extra: { 'GET /api/v1/accounts/check-email': () => ok({ available: false }) },
    ready: async () => {
      type(screen.getByLabelText(/^이메일/), 'user@example.com');
      fireEvent.click(screen.getByRole('button', { name: '중복 확인' }));
      await until(['이미 쓰이고 있는 이메일입니다']);
    },
  },
  {
    name: '가입 — 계정을 만듦, 메일을 확인하세요',
    path: '/signup',
    extra: SIGNUP_ROUTES,
    ready: async () => {
      submitAccount();
      await until(['메일을 확인하세요', '인증 메일 다시 받기'], main);
    },
  },
  {
    // 인증한 뒤 처음 로그인하면 프로필이 없어 이리로 온다(pages/LoginPage.tsx).
    name: '가입 — 프로필 단계, 닉네임 중복 확인',
    path: '/signup/profile',
    as: ME,
    extra: { ...NO_PROFILE, 'GET /api/v1/members/check-nickname': () => ok({ available: true }) },
    ready: async () => {
      type(await screen.findByLabelText(/^닉네임/), '새닉');
      fireEvent.click(screen.getByRole('button', { name: '중복 확인' }));
      await until(['쓸 수 있는 닉네임입니다']);
      // 머리글의 프로필 조회가 그려질 때까지. 프로필 등록 화면에서는 그리로 가는 링크를 두지 않는다(components/ui.tsx).
      await until([MY_PROFILE.M001.text], banner);
    },
  },
  {
    name: '로그인 — 인증 전의 계정(AU006)',
    path: '/login',
    extra: { 'POST /api/v1/auth/login': () => fail(403, 'AU006') },
    ready: async () => {
      fireEvent.submit(main().querySelector('form')!);
      await errorShown();
      await until(['인증 메일 다시 받기'], main);
    },
  },
  {
    name: '로그인 — 잠긴 이메일(AU005)',
    path: '/login',
    extra: { 'POST /api/v1/auth/login': () => fail(401, 'AU005') },
    ready: async () => {
      fireEvent.submit(main().querySelector('form')!);
      await until([ERROR_SENTENCES.AU005.text], main);
    },
  },
  {
    name: '로그인 — 요청 수 제한(C009), 기다릴 시간이 있음',
    path: '/login',
    extra: { 'POST /api/v1/auth/login': () => ({ ...TOO_MANY, headers: { 'retry-after': '90' } }) },
    ready: async () => {
      fireEvent.submit(main().querySelector('form')!);
      await until(['1분 30초 뒤에 다시 시도해 주세요.'], main);
    },
  },
  {
    name: '로그인 — 요청 수 제한(C009), 기다릴 시간이 없음',
    path: '/login',
    extra: { 'POST /api/v1/auth/login': () => TOO_MANY },
    ready: async () => {
      fireEvent.submit(main().querySelector('form')!);
      await until([ERROR_SENTENCES.C009.text], main);
    },
  },
  {
    name: '이메일 인증 — 링크를 연 화면',
    path: VERIFY_LINK,
    ready: () => until(['이메일 인증하기', '인증 메일 다시 받기'], main),
  },
  {
    name: '이메일 인증 — 마침',
    path: VERIFY_LINK,
    extra: { [CONFIRM]: () => NO_CONTENT },
    ready: async () => {
      await pressVerify();
      await until(['이메일 인증을 마쳤습니다.', '로그인하기'], main);
    },
  },
  {
    name: '이메일 인증 — 쓸 수 없는 링크(AU007)',
    path: VERIFY_LINK,
    extra: { [CONFIRM]: () => fail(400, 'AU007') },
    ready: async () => {
      await pressVerify();
      await errorShown();
      await until(['로그인하기', '인증 메일 다시 받기'], main);
    },
  },
  {
    name: '이메일 인증 — 확인이 응답 없음',
    path: VERIFY_LINK,
    extra: { [CONFIRM]: () => 'no-response' },
    ready: async () => {
      await pressVerify();
      await errorShown();
    },
  },
  {
    name: '이메일 인증 — 링크에 토큰이 없음',
    path: '/verify-email',
    ready: () => until(['인증 링크를 찾지 못했습니다.'], main),
  },
  {
    name: '인증 메일 다시 받기 — 입력 전',
    path: '/verify-email/resend',
    ready: () => until(['인증 메일 보내기'], main),
  },
  {
    name: '인증 메일 다시 받기 — 요청을 받음',
    path: '/verify-email/resend',
    extra: { [RESEND]: () => ACCEPTED },
    ready: async () => {
      type(screen.getByLabelText(/^이메일/), 'new@example.com');
      fireEvent.submit(main().querySelector('form')!);
      await until(['요청을 받았습니다.'], main);
    },
  },
  {
    name: '비밀번호 찾기 — 입력 전',
    path: '/reset-password/request',
    ready: () => until(['재설정 메일 보내기'], main),
  },
  {
    name: '비밀번호 찾기 — 요청을 받음',
    path: '/reset-password/request',
    extra: { [REQUEST_RESET]: () => ACCEPTED },
    ready: async () => {
      type(screen.getByLabelText(/^이메일/), 'new@example.com');
      fireEvent.submit(main().querySelector('form')!);
      await until(['요청을 받았습니다.'], main);
    },
  },
  {
    name: '비밀번호 재설정 — 링크를 연 화면',
    path: RESET_LINK,
    ready: () => until(['비밀번호 바꾸기', '비밀번호 찾기'], main),
  },
  {
    name: '비밀번호 재설정 — 마침',
    path: RESET_LINK,
    extra: { [CONFIRM_RESET]: () => NO_CONTENT },
    ready: async () => {
      await submitNewPassword();
      await until(['비밀번호를 바꿨습니다.', '로그인하기'], main);
    },
  },
  {
    name: '비밀번호 재설정 — 쓸 수 없는 링크(AU007)',
    path: RESET_LINK,
    extra: { [CONFIRM_RESET]: () => fail(400, 'AU007') },
    ready: async () => {
      await submitNewPassword();
      await errorShown();
      await until(['비밀번호 찾기'], main);
    },
  },
  {
    name: '비밀번호 재설정 — 확인이 응답 없음',
    path: RESET_LINK,
    extra: { [CONFIRM_RESET]: () => 'no-response' },
    ready: async () => {
      await submitNewPassword();
      await errorShown();
    },
  },
  {
    name: '비밀번호 재설정 — 링크에 토큰이 없음',
    path: '/reset-password',
    ready: () => until(['재설정 링크를 찾지 못했습니다.', '비밀번호 찾기'], main),
  },
  {
    name: '목록 — 응답 없음',
    path: '/posts',
    extra: { 'GET /api/v1/posts': () => 'no-response' },
    ready: errorShown,
  },
  {
    name: '목록 — 모르는 코드',
    path: '/posts',
    extra: { 'GET /api/v1/posts': () => fail(400, 'X999', [], '새로 생긴 오류입니다.') },
    ready: errorShown,
  },
  {
    name: '목록 — 입력칸이 없는 필드의 오류',
    path: '/posts',
    extra: { 'GET /api/v1/posts': () => fail(400, 'C001', [{ field: 'page', message: '0 이상이어야 합니다' }]) },
    ready: errorShown,
  },
  {
    name: '머리글 — 닉네임을 받지 못함',
    path: '/posts',
    as: ME,
    extra: { 'GET /api/v1/members/me': () => 'no-response' },
    ready: () =>
      Promise.all([
        until([POST.title], main),
        waitFor(() => {
          expect(requests).toContain('GET /api/v1/members/me');
          expect(banner()).not.toHaveTextContent('…');
        }),
      ]),
  },
  {
    name: '목록 — 등록된 글이 없음',
    path: '/posts',
    extra: { 'GET /api/v1/posts': () => ok(pageOf([])) },
    ready: () => until(['등록된 게시글이 없습니다'], main),
  },
  {
    name: '목록 — 검색 결과가 없음',
    path: '/posts',
    extra: { 'GET /api/v1/posts': () => ok(pageOf([])) },
    ready: async () => {
      await until(['등록된 게시글이 없습니다'], main);
      type(screen.getByLabelText('검색어'), '없는 낱말');
      fireEvent.click(screen.getByRole('button', { name: '검색' }));
      await until(['검색 결과가 없습니다'], main);
    },
  },
  {
    name: '내 글 — 쓴 글이 없음',
    path: '/posts/mine',
    as: ME,
    extra: { 'GET /api/v1/posts/me': () => ok(pageOf([])) },
    ready: () => until(['쓴 글이 없습니다'], main),
  },
  {
    name: '글 상세 — 댓글이 없음',
    path: '/posts/1',
    extra: { 'GET /api/v1/posts/1/comments': () => ok(pageOf([])) },
    ready: () => until(['댓글이 없습니다'], main),
  },
  {
    name: '머리글 — 로그아웃하지 못함',
    path: '/posts',
    as: ME,
    extra: { 'POST /api/v1/auth/logout': () => fail(500, 'C005') },
    ready: async () => {
      await until(['테스트닉'], banner);
      fireEvent.click(within(banner()).getByRole('button', { name: /로그아웃/ }));
      await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('로그아웃하지 못했습니다.'));
    },
  },
  {
    name: '머리글 아래 — 공개 화면에서 세션이 끝남',
    path: '/posts',
    as: ME,
    extra: {
      'GET /api/v1/members/me': () => fail(401, 'A003'),
      'POST /api/v1/auth/reissue': () => fail(401, 'A002'),
    },
    ready: () => waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('로그인 상태를 이어가지 못했습니다.')),
  },
  {
    name: '마이페이지 — 탈퇴한 프로필',
    path: '/me',
    as: ME,
    extra: WITHDRAWN_PROFILE_ROUTES,
    ready: () => waitFor(() => expect(linksTo('/signup', main())).toHaveLength(1)),
  },
  {
    name: '글쓰기 — 탈퇴한 프로필',
    path: '/posts/new',
    as: ME,
    extra: { ...WITHDRAWN_PROFILE_ROUTES, 'POST /api/v1/posts': () => fail(403, 'S002') },
    ready: async () => {
      await until(['새 글']);
      fireEvent.submit(main().querySelector('form')!);
      await waitFor(() => expect(linksTo('/signup', main())).toHaveLength(1));
    },
  },
  {
    name: '프로필 등록 — 탈퇴한 프로필은 다시 등록할 수 없음',
    path: '/signup/profile',
    as: ME,
    extra: { ...NO_PROFILE, 'POST /api/v1/members': () => fail(409, 'M007') },
    ready: async () => {
      fireEvent.submit(main().querySelector('form')!);
      await waitFor(() => expect(linksTo('/signup', main())).toHaveLength(1));
    },
  },
  // 회원 목록(F-11) — 머리글의 「회원 관리」 링크도 이 상태에 있다.
  {
    name: '회원 목록 — 프로필 없음·탈퇴·잠김·미인증이 섞인 페이지',
    path: '/admin/members',
    as: ADMIN,
    ready: () =>
      Promise.all([
        until(['관리자닉', '프로필 없음', '프로필 탈퇴', '잠김', '미인증', '회원 관리']),
        until(['테스트닉'], banner),
      ]),
  },
  {
    name: '회원 목록 — 빈 페이지',
    path: '/admin/members',
    as: ADMIN,
    extra: { 'GET /api/v1/accounts': () => ok({ ...pageOf([]), size: 20, totalPages: 0 }) },
    ready: () => until(['계정이 없습니다'], main),
  },
  {
    name: '회원 목록 — 조건에 맞는 계정이 없음',
    path: '/admin/members',
    as: ADMIN,
    extra: {
      'GET /api/v1/accounts': (config) =>
        (config.params as { role?: string } | undefined)?.role
          ? ok({ ...pageOf([]), size: 20, totalPages: 0 })
          : ok({ ...pageOf(ADMIN_ACCOUNTS), size: 20 }),
    },
    ready: async () => {
      await until(['관리자닉'], main);
      fireEvent.change(screen.getByRole('combobox', { name: '역할' }), { target: { value: 'ADMIN' } });
      await until(['조건에 맞는 계정이 없습니다'], main);
    },
  },
  {
    name: '회원 목록 — 닉네임을 받지 못함',
    path: '/admin/members',
    as: ADMIN,
    extra: { 'GET /api/v1/members': () => fail(500, 'C005') },
    ready: () => Promise.all([until(['닉네임을 불러오지 못했습니다.', '불러오지 못함'], main), errorShown()]),
  },
  {
    name: '회원 목록 — 관리자가 아님',
    path: '/admin/members',
    as: ME,
    extra: { 'GET /api/v1/accounts': () => fail(403, 'A004') },
    ready: () => Promise.all([until(['관리자만 볼 수 있는 화면입니다.'], main), errorShown()]),
  },
];

describe('화면마다 보이는 문구', () => {
  it.each(COPY_STATES)('$name — 검사 목록에 걸리는 것이 없다', async ({ path, as, extra, ready }) => {
    await renderApp(path, { as, extra });
    await ready();

    expect(hits()).toEqual([]);
    // 프로덕션 화면의 문장은 「~다」 체로 끝나지 않는다(CLAUDE.md 「화면 문구와 오류 표시」).
    expect(plainEndings()).toEqual([]);
  });
});

describe('이미지 첨부 (F-15)', () => {
  const create = 'POST /api/v1/posts';
  const upload42 = 'POST /api/v1/posts/42/attachments';
  const detail42 = 'GET /api/v1/posts/42';
  const profile = 'GET /api/v1/members/me';
  const reissue = 'POST /api/v1/auth/reissue';

  it.each([
    ['첨부만', [upload42], null],
    ['첨부 먼저', [upload42, profile], null],
    ['프로필 먼저', [profile, upload42], null],
    ['프로필로 만료 후 첨부 201', [profile], created(ATTACHMENT)],
    ['프로필로 만료 후 첨부 400', [profile], fail(400, 'AT002')],
    ['프로필로 만료 후 첨부 401', [profile], fail(401, 'A003')],
  ] as const)('재발급 거절 시 로그인에서 등록 글과 파일별 결과를 한 번만 보인다 — %s', async (_, order, late) => {
    const held = new Map<string, { config: InternalAxiosRequestConfig; reply: (value: Reply) => void }>();
    const hold = (config: InternalAxiosRequestConfig) =>
      new Promise<Reply>((reply) => held.set(keyOf(config), { config, reply }));
    const send = vi.fn((config: InternalAxiosRequestConfig) => {
      const name = config.data.get('file').name;
      if (name === '풍경.png') return created(ATTACHMENT);
      if (name === '오류.png') return fail(400, 'AT002');
      return hold(config);
    });
    await renderApp('/posts/new', { as: ME, strict: true, extra: {
      [create]: () => created({ ...POST_DETAIL, id: 42 }),
      [upload42]: send,
      [reissue]: hold,
    } });
    const { useAuthStore } = await import('@/stores/authStore');
    const { default: http } = await import('@/lib/api/client');
    const ended: string[] = [];
    const observer = http.interceptors.response.use(undefined, (error: AxiosError) => {
      if (error.response?.status === 401) ended.push(keyOf(error.config!));
      throw error;
    });
    const failures: unknown[] = [];
    const stop = useAuthStore.subscribe(({ sessionFailure }) => {
      if (sessionFailure) failures.push(sessionFailure);
    });
    await sendFiles(...['풍경.png', '오류.png', '만료.png', '대기.png'].map((name) => imageFile(name)));
    await waitFor(() => expect(held.has(upload42)).toBe(true));
    if (order.some((key) => key === profile)) {
      await within(banner()).findByText(PROFILE.nickname);
      routes[profile] = hold;
      fireEvent(window, new Event('offline'));
      fireEvent(window, new Event('online'));
      await waitFor(() => expect(held.has(profile)).toBe(true));
    }
    // 401이 복구 인터셉터에 들어가고, 같은 재발급이 끝날 때까지 원요청은 어느 쪽도 끝나지 않는다.
    for (const key of order) {
      const request = held.get(key)!;
      await act(async () => request.reply(fail(401, 'A003')));
      expect(request.config).toHaveProperty('_retried', true);
      expect(requests.filter((r) => r === reissue)).toHaveLength(1);
      expect(ended).toEqual([]);
    }
    await act(async () => held.get(reissue)!.reply(fail(401, 'A002')));
    http.interceptors.response.eject(observer);
    expect(ended.sort()).toEqual([...order].sort());
    expect(requests.filter((r) => r === reissue)).toHaveLength(1);
    await until(['로그인 상태를 이어가지 못했습니다.', 'A003'], main);
    await until(['게시글이 등록되었습니다', '게시글 보기'], main);
    expect(location.pathname).toBe('/login');
    expect(screen.getByRole('link', { name: '게시글 보기' })).toHaveAttribute('href', '/posts/42');
    expect(send.mock.calls.map(([c]) => c.data.get('file').name)).toEqual(['풍경.png', '오류.png', '만료.png']);
    const rows = within(resultList()).getAllByRole('listitem');
    expect(rows).toHaveLength(4);
    expect(rows[0]).toHaveTextContent('풍경.png첨부 완료');
    expect(rows[1]).toHaveTextContent('오류.png');
    expect(rows[1]).toContainElement(codeShown('AT002'));
    expect(rows[2]).toHaveTextContent('만료.png');
    if (late) {
      expect(rows[2]).toHaveTextContent('첨부 결과를 확인하지 못했습니다');
      expect(rows[2]).not.toHaveTextContent(/첨부 완료|첨부하지 못했습니다|보내지 않았습니다/);
      expect(rows[2].querySelector('[data-error-code]')).toBeNull();
      expect(section(/^로그인$/)).toContainElement(codeShown('A003'));
      expect(main()).toHaveTextContent('게시글에서 첨부 결과를 확인하고 빠진 이미지만 다시 선택해 주세요.');
    } else {
      expect(rows[2]).toContainElement(codeShown('A003'));
    }
    expect(document.querySelectorAll('[data-error-code="A003"]')).toHaveLength(1);
    expect(rows[3]).toHaveTextContent(/대기.png.*파일을 보내지 않았습니다/);
    expect(rows[3].querySelector('[data-error-code]')).toBeNull();
    expect(hits()).toEqual([]);
    expect(plainEndings()).toEqual([]);
    expect(useAuthStore.getState().sessionFailure).toBeNull();
    expect(failures).toHaveLength(1);
    // JSON으로만 보면 File·FormData는 빈 객체가 되고 AxiosError는 요청 설정 일부를 가린다.
    function checkNotice(value: unknown) {
      expect(value).not.toBeInstanceOf(Blob);
      expect(value).not.toBeInstanceOf(FormData);
      expect(value).not.toBeInstanceOf(Error);
      expect(typeof value).not.toBe('function');
      if (typeof value === 'object' && value !== null) {
        expect(value).not.toHaveProperty('config');
        expect(value).not.toHaveProperty('headers');
        for (const child of Object.values(value)) checkNotice(child);
      }
    }
    checkNotice(failures);
    const notice = JSON.stringify(failures);
    expect(notice).not.toContain(tokenOf(ME));
    expect(notice).not.toContain('RT-1');
    expect(sessionStorage.length).toBe(0);
    if (late) {
      const snapshot = main().textContent;
      await act(async () => held.get(upload42)!.reply(late));
      expect(location.pathname).toBe('/login');
      expect(main().textContent).toBe(snapshot);
      expect(JSON.stringify(failures)).toBe(notice);
      expect(useAuthStore.getState().sessionFailure).toBeNull();
      expect(useAuthStore.getState().accessToken).toBeNull();
      expect(sessionStorage.length).toBe(0);
      expect(send).toHaveBeenCalledTimes(3);
      expect(requests.filter((r) => r === reissue)).toHaveLength(1);
    }
    stop();
    fireEvent.click(within(main()).getByRole('link', { name: '가입' }));
    await screen.findByRole('heading', { name: '계정 만들기' });
    fireEvent.click(within(banner()).getByRole('link', { name: '로그인' }));
    await screen.findByRole('heading', { name: '로그인' });
    expect(screen.queryByRole('list', { name: '첨부 결과' })).toBeNull();
    expect(screen.queryByRole('link', { name: '게시글 보기' })).toBeNull();
    expect(codeShown('A003')).toBeNull();
  });

  it('재로그인한 뒤 앞 글의 늦은 첨부 401이 새 세션과 다음 글의 첨부 안내를 건드리지 않는다', async () => {
    const held = new Map<string, (reply: Reply) => void>();
    const hold = (config: InternalAxiosRequestConfig) =>
      new Promise<Reply>((reply) => held.set(keyOf(config), reply));
    const next = { grantType: 'Bearer', accessToken: tokenOf(ADMIN), refreshToken: 'RT-2', accessTokenExpiresIn: 1800 };
    await renderApp('/posts/new', { as: ME, extra: {
      [profile]: hold,
      [create]: () => created(POST_DETAIL),
      [UPLOAD]: hold,
      [reissue]: () => fail(401, 'A002'),
      'POST /api/v1/auth/login': () => ok(next),
    } });
    await sendFiles(imageFile('이전.png'), imageFile('미전송.png'));
    await waitFor(() => expect(held.has(UPLOAD)).toBe(true));
    await act(async () => held.get(profile)!(fail(401, 'A003')));
    await until(['이전.png', '첨부 결과를 확인하지 못했습니다'], main);
    routes[profile] = () => ok({ accountId: ADMIN.sub, nickname: '관리자닉' });
    routes[create] = () => created({ ...POST_DETAIL, id: 42, writerId: ADMIN.sub });
    routes[upload42] = hold;
    fireEvent.submit(main().querySelector('form')!);
    fireEvent.click(await screen.findByRole('button', { name: '새 글' }));
    await sendFiles(imageFile('새파일.png'));
    await waitFor(() => expect(held.has(upload42)).toBe(true));
    const { useAuthStore } = await import('@/stores/authStore');
    await act(async () => held.get(UPLOAD)!(fail(401, 'A003')));
    expect(useAuthStore.getState()).toMatchObject({
      accessToken: next.accessToken, refreshToken: next.refreshToken, sessionFailure: null,
    });
    expect(location.pathname).toBe('/posts/new');
    expect(requests.filter((key) => key === UPLOAD || key === upload42 || key === reissue))
      .toEqual([UPLOAD, reissue, upload42]);
    await act(async () => held.get(upload42)!(fail(401, 'A003')));
    await until(['새파일.png', '게시글 보기'], main);
    expect(location.pathname).toBe('/login');
    expect(resultList()).toContainElement(codeShown('A003'));
    expect(main()).not.toHaveTextContent(/이전.png|미전송.png/);
    expect(screen.getByRole('link', { name: '게시글 보기' })).toHaveAttribute('href', '/posts/42');
  });

  it.each([
    ['첨부', '화면 이동'], ['첨부', '로그아웃'],
    ['재발급', '화면 이동'], ['재발급', '로그아웃'],
  ])('%s 응답 전에 %s하면 늦은 만료로 첨부 결과를 넘기지 않는다', async (waiting, action) => {
    let resume!: (reply: Reply) => void;
    const pending = new Promise<Reply>((resolve) => { resume = resolve; });
    await renderApp('/posts/new', { as: ME, extra: {
      [create]: () => created(POST_DETAIL),
      [UPLOAD]: () => waiting === '첨부' ? pending : fail(401, 'A003'),
      'POST /api/v1/auth/logout': () => NO_CONTENT,
      [reissue]: () => waiting === '재발급' ? pending : fail(401, 'A002'),
    } });
    await sendFiles(imageFile('첫째.png'), imageFile('둘째.png'));
    await until(['이미지를 올리고 있습니다 (1/2)'], main);
    await waitFor(() => expect(requests).toContain(waiting === '재발급' ? reissue : UPLOAD));
    if (action === '로그아웃') {
      fireEvent.click(within(banner()).getByRole('button', { name: '로그아웃' }));
      await screen.findByRole('heading', { name: '로그인' });
      await within(banner()).findByRole('link', { name: '로그인' });
    } else {
      fireEvent.click(within(banner()).getByRole('link', { name: '내 글' }));
      await until([POST.title], main);
    }
    const { useAuthStore } = await import('@/stores/authStore');
    const failures: unknown[] = [];
    const stop = useAuthStore.subscribe(({ sessionFailure }) => {
      if (sessionFailure) failures.push(sessionFailure);
    });
    await act(async () => resume(fail(401, waiting === '재발급' ? 'A002' : 'A003')));
    stop();
    if (action === '화면 이동') {
      await until(['로그인 상태를 이어가지 못했습니다.', 'A003'], main);
      expect(screen.queryByRole('list', { name: '첨부 결과' })).toBeNull();
      // 원래 오류의 요청 설정에는 인증 헤더와 첨부 요청 식별자가 있다.
      expect(failures).toHaveLength(1);
      const error = failures[0] as AxiosError;
      expect(error.config).toBeUndefined();
      expect(error.response?.config.data).toBeUndefined();
      expect(error.response?.config.headers.Authorization).toBeUndefined();
      expect(error.response?.config).not.toHaveProperty('_noticeId');
    } else {
      expect(failures).toHaveLength(0);
      expect(codeShown('A003')).toBeNull();
      expect(requests.filter((r) => r === reissue)).toHaveLength(waiting === '재발급' ? 1 : 0);
    }
    expect(location.pathname).toBe('/login');
    expect(requests.filter((r) => r === UPLOAD)).toHaveLength(1);
    expect(screen.queryByRole('link', { name: '게시글 보기' })).toBeNull();
    expect(main()).not.toHaveTextContent(/첫째.png|둘째.png/);
  });

  it('생성 응답과 각 첨부 응답을 기다리고 새 글의 상세로 이동한다', async () => {
    let createDone!: (reply: Reply) => void;
    let firstDone!: (reply: Reply) => void;
    const saved = new Promise<Reply>((resolve) => { createDone = resolve; });
    const first = new Promise<Reply>((resolve) => { firstDone = resolve; });
    const post = { ...POST_DETAIL, id: 42 };
    const other = { ...ATTACHMENT, id: 9, originalFilename: '바다.png' };
    const send = vi.fn(({ data }: InternalAxiosRequestConfig) =>
      data.get('file').name === '풍경.png' ? first : created(other),
    );
    const sent = () => requests.filter((r) => r === create || r.endsWith('/attachments') || r === detail42);
    await renderApp('/posts/new', { as: ME, extra: {
      [create]: () => saved,
      [UPLOAD]: send,
      [upload42]: send,
      [detail42]: () => ok({ ...post, attachments: [ATTACHMENT, other] }),
      'GET /api/v1/posts/42/comments': () => ok({ ...pageOf([COMMENT]), size: 20 }),
    } });
    type(screen.getByLabelText(/^제목/), post.title);
    type(screen.getByLabelText(/^본문/), post.content);
    await sendFiles(imageFile('풍경.png'), imageFile('바다.png'));
    await waitFor(() => expect(sent()).toEqual([create]));
    await act(async () => createDone(created(post)));
    expect(sent()).toEqual([create, upload42]);
    expect(send.mock.calls[0][0].data.get('file').name).toBe('풍경.png');
    await act(async () => firstDone(created(ATTACHMENT)));
    expect(sent()).toEqual([create, upload42, upload42, detail42]);
    expect(send.mock.calls.map(([c]) => c.data.get('file').name)).toEqual(['풍경.png', '바다.png']);
    expect(location.pathname).toBe('/posts/42');
    const gallery = await screen.findByRole('list', { name: '첨부 이미지' });
    expect(within(gallery).getAllByRole('img').map((img) => img.getAttribute('alt'))).toEqual(['풍경.png', '바다.png']);
    expect(screen.queryByLabelText(/^제목/)).toBeNull();
  });

  it('글 작성이 거절되면 첨부 요청 없이 입력과 선택을 유지한다', async () => {
    await renderApp('/posts/new', { as: ME, extra: {
      [create]: () => fail(400, 'C001'),
      [UPLOAD]: () => created(ATTACHMENT),
    } });
    type(screen.getByLabelText(/^본문/), POST_DETAIL.content);
    await sendFiles(imageFile('첫째.png'), imageFile('둘째.png'));
    await waitFor(() => expect(codeShown('C001')).toBeVisible());
    expect(requests.filter((r) => r.startsWith('POST '))).toEqual([create]);
    expect(location.pathname).toBe('/posts/new');
    expect(screen.getByLabelText(/^본문/)).toHaveValue(POST_DETAIL.content);
    expect(screen.getByRole('list', { name: '선택한 이미지' })).toHaveTextContent(/첫째.png.*둘째.png/);
    expect(screen.getByRole('button', { name: '등록' })).toBeEnabled();
    expect(screen.queryByRole('link', { name: '게시글 보기' })).toBeNull();
  });

  it('글이 등록돼야 파일별로 보내고 실패한 파일과 코드를 구분한다', async () => {
    const send = vi.fn(({ data }: InternalAxiosRequestConfig) =>
      data.get('file').name === '오류.png' ? fail(400, 'AT002') : created(ATTACHMENT),
    );
    await renderApp('/posts/new', {
      as: ME, extra: { [create]: () => created(POST_DETAIL), [UPLOAD]: send },
    });
    await until(['촬영 위치'], main);
    type(screen.getByLabelText(/^제목/), POST.title);
    type(screen.getByLabelText(/^본문/), POST_DETAIL.content);
    await sendFiles(imageFile('오류.png'), imageFile('풍경.png'));
    await until(['게시글이 등록되었습니다', '게시글 보기'], main);
    expect(requests.filter((r) => r === create || r === UPLOAD)).toEqual([create, UPLOAD, UPLOAD]);
    expect(send.mock.calls.map(([c]) => c.data.get('file').name)).toEqual(['오류.png', '풍경.png']);
    for (const [config] of send.mock.calls) {
      expect(config.headers.Authorization).toBe(`Bearer ${tokenOf(ME)}`);
      expect(config.timeout).toBe(60_000);
      expect(config.data).toBeInstanceOf(FormData);
      expect([...config.data.keys()]).toEqual(['file']);
    }
    const results = within(resultList()).getAllByRole('listitem');
    expect(results[0]).toHaveTextContent(/오류.png.*첨부하지 못했습니다/);
    expect(results[0].querySelector('[data-error-code="AT002"]')).toBeVisible();
    expect(results[1]).toHaveTextContent('풍경.png첨부 완료');
    expect(screen.getByRole('link', { name: '게시글 보기' })).toHaveAttribute('href', '/posts/1');
    expect(screen.queryByRole('button', { name: '등록' })).toBeNull();
  });

  it('첫 첨부 중 세션이 바뀌면 다음 파일은 보내지 않는다', async () => {
    let finish!: (reply: Reply) => void;
    const pending = new Promise<Reply>((resolve) => { finish = resolve; });
    await renderApp('/posts/new', {
      as: ME, extra: { 'POST /api/v1/posts': () => created(POST_DETAIL), [UPLOAD]: () => pending },
    });
    await sendFiles(imageFile('첫째.png'), imageFile('둘째.png'));
    await until(['이미지를 올리고 있습니다 (1/2)'], main);
    expect(hits()).toEqual([]);
    expect(plainEndings()).toEqual([]);
    const { useAuthStore } = await import('@/stores/authStore');
    await act(async () => {
      useAuthStore.getState().setTokens({
        grantType: 'Bearer', accessToken: tokenOf(ADMIN), refreshToken: 'RT-2', accessTokenExpiresIn: 1800,
      });
      finish(created(ATTACHMENT));
    });
    await until(['로그인 상태가 바뀌어 파일을 보내지 않았습니다.'], main);
    expect(requests.filter((r) => r === UPLOAD)).toHaveLength(1);
    expect(hits()).toEqual([]);
    expect(plainEndings()).toEqual([]);
  });

  it('42번 글에 한도와 같은 크기만 보내고 그 글을 다시 읽는다. 1바이트 초과 파일에는 코드가 없다', async () => {
    const image = { ...ATTACHMENT, originalFilename: '한도.png', size: 5_242_880 };
    const send = vi.fn((_: InternalAxiosRequestConfig) => created(image));
    await renderApp('/posts/42', { as: ME, extra: {
      [detail42]: () => ok({ ...POST_DETAIL, id: 42, attachments: send.mock.calls.length ? [image] : [] }),
      'GET /api/v1/posts/42/comments': () => ok({ ...pageOf([]), size: 20 }),
      [upload42]: send,
      [UPLOAD]: () => created(image),
    } });
    await sendFiles(imageFile('초과.png', 5_242_881), imageFile('한도.png', 5_242_880));
    await until(['첨부 완료'], main);
    expect(requests.filter((key) => key.endsWith('/attachments') || /^GET \/api\/v1\/posts\/\d+$/.test(key)))
      .toEqual([detail42, upload42, detail42]);
    const gallery = await screen.findByRole('list', { name: '첨부 이미지' });
    expect(within(gallery).getByRole('img', { name: '한도.png' })).toBeVisible();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].data.get('file').size).toBe(5_242_880);
    const results = within(resultList()).getAllByRole('listitem');
    expect(results[0]).toHaveTextContent(/초과.png.*파일 하나의 크기는 5MB 이하여야 합니다/);
    expect(results[0].querySelector('[data-error-code]')).toBeNull();
    expect(results[1]).toHaveTextContent('한도.png첨부 완료');
  });

  it('크기 때문에 보낸 파일이 없으면 상세를 다시 읽지 않는다', async () => {
    await renderApp('/posts/1', { as: ME });
    await sendFiles(imageFile('초과.png', 5_242_881));
    await until(['첨부하지 못했습니다'], main);
    expect(requests.filter((r) => r === DETAIL || r === UPLOAD)).toEqual([DETAIL]);
    expect(resultList()).toHaveTextContent(/초과.png.*파일 하나의 크기는 5MB 이하여야 합니다/);
    expect(resultList().querySelector('[data-error-code]')).toBeNull();
  });

  it.each([
    [400, 'C001', '입력한 내용을 확인해 주세요.'],
    [409, 'AT003', '한 게시글에 첨부할 수 있는 파일 수를 넘었습니다.'],
    [413, 'C008', '파일 하나의 크기는 5MB 이하여야 합니다.'],
    [403, 'P002', '글 작성자만 이미지를 첨부할 수 있습니다.'],
  ] as const)('첨부 실패 %i %s를 그 파일에 표시한다', async (status, code, text) => {
    await renderApp('/posts/1', { as: ME, extra: { [UPLOAD]: () => fail(status, code) } });
    await sendFiles(imageFile('사진.png', code === 'C001' ? 0 : 10));
    await until([text, code], main);
    expect(requests.filter((r) => r === DETAIL || r === UPLOAD)).toEqual([DETAIL, UPLOAD]);
    expect(resultList()).toHaveTextContent('사진.png');
    expect(resultList()).toContainElement(codeShown(code));
    expect(resultList()).toHaveTextContent(text);
    expect(hits()).toEqual([]);
  });

  it('첨부 요청이 P001이면 다시 조회하지 않고 이전 글을 숨긴다', async () => {
    await renderApp('/posts/1', { as: ME, extra: { ...GALLERY, [UPLOAD]: () => fail(404, 'P001') } });
    expect(await screen.findByAltText('풍경.png')).toBeVisible();
    await sendFiles(imageFile('사진.png'));
    await waitFor(() => expect(codeShown('P001')).toBeVisible());
    expect(requests.filter((r) => r === DETAIL || r === UPLOAD)).toEqual([DETAIL, UPLOAD]);
    expect(resultList()).toContainElement(codeShown('P001'));
    expect(main()).not.toHaveTextContent(POST_DETAIL.content);
    expect(screen.queryByRole('list', { name: '첨부 이미지' })).toBeNull();
    expect(screen.queryByLabelText(/^이미지 첨부/)).toBeNull();
  });

  it.each(['성공', '실패'])('첨부 응답이 없으면 재조회 %s 후에도 파일명과 연결 실패를 남긴다', async (result) => {
    await renderApp('/posts/1', { as: ME, extra: { [UPLOAD]: () => 'no-response' } });
    await until([POST.title], main);
    routes[DETAIL] = () => result === '성공' ? ok({ ...POST_DETAIL, attachments: [ATTACHMENT] }) : fail(500, 'C005');
    await sendFiles(imageFile('풍경.png'));
    if (result === '성공') expect(await screen.findByAltText('풍경.png')).toBeVisible();
    else await waitFor(() => expect(codeShown('C005')).toBeVisible());
    expect(requests.filter((r) => r === DETAIL || r === UPLOAD)).toEqual([DETAIL, UPLOAD, DETAIL]);
    expect(resultList()).toHaveTextContent('풍경.png');
    expect(resultList()).toHaveTextContent(NO_RESPONSE);
    expect(resultList()).not.toHaveTextContent(/크기|5MB/);
    expect(resultList().querySelector('[data-error-code]')).toBeNull();
  });

  it.each([[500, 'C005'], [404, 'P001']] as const)(
    '첨부 일부 성공 후 재조회가 %i %s이면 파일별 결과만 남기고 이전 글은 숨긴다',
    async (status, code) => {
      await renderApp('/posts/1', { as: ME, extra: {
        ...GALLERY,
        [UPLOAD]: ({ data }) => data.get('file').name === '구름.png'
          ? created({ ...ATTACHMENT, id: 9, originalFilename: '구름.png' })
          : fail(409, 'AT003'),
      } });
      expect(await screen.findByAltText('풍경.png')).toBeVisible();
      routes[DETAIL] = () => fail(status, code);
      await sendFiles(imageFile('구름.png'), imageFile('오류.png'));
      await waitFor(() => expect(codeShown(code)).toBeVisible());
      expect(requests.filter((r) => r === DETAIL || r === UPLOAD)).toEqual([DETAIL, UPLOAD, UPLOAD, DETAIL]);
      const rows = within(resultList()).getAllByRole('listitem');
      expect(rows[0]).toHaveTextContent('구름.png첨부 완료');
      expect(rows[1]).toHaveTextContent(/오류.png.*첨부하지 못했습니다/);
      expect(rows[1]).toContainElement(codeShown('AT003'));
      expect(main()).not.toHaveTextContent(POST_DETAIL.content);
      expect(screen.queryByRole('list', { name: '첨부 이미지' })).toBeNull();
      expect(screen.queryByLabelText(/^이미지 첨부/)).toBeNull();
      expect(hits()).toEqual([]);
      expect(plainEndings()).toEqual([]);
    },
  );

  it.each([
    ['다른 일반 회원', { ...ME, sub: 12 }, 9],
    ['다른 관리자', ADMIN, 3],
  ] as const)('%s에게는 받은 순서의 공개 이미지만 보인다', async (_, as, secondId) => {
    const attachments = [ATTACHMENT, { ...ATTACHMENT, id: secondId, originalFilename: '바다.png' }];
    await renderApp('/posts/1', { as, extra: { [DETAIL]: () => ok({ ...POST_DETAIL, attachments }) } });
    const list = await screen.findByRole('list', { name: '첨부 이미지' });
    const base = import.meta.env.VITE_API_MODE === 'proxy' ? '' : (import.meta.env.VITE_BOARD_BASE_URL ?? '').replace(/\/+$/, '');
    const links = within(list).getAllByRole('link');
    expect(links).toHaveLength(2);
    for (const [index, id] of [7, secondId].entries()) {
      const url = `${base}/api/v1/attachments/${id}`;
      expect(links[index]).toHaveAttribute('href', url);
      const image = within(links[index]).getByRole('img');
      expect(image).toHaveAttribute('alt', index === 0 ? '풍경.png' : '바다.png');
      expect(image).toHaveAttribute('src', url);
    }
    expect(screen.queryByLabelText(/^이미지 첨부/)).toBeNull();
    expect(screen.queryByRole('button', { name: /첨부 삭제|이미지 올리기/ })).toBeNull();
  });

  it('관리자도 자신의 글에 이미지를 올리고 삭제할 수 있다', async () => {
    await renderApp('/posts/1', { as: ADMIN, extra: {
      [DETAIL]: () => ok({ ...POST_DETAIL, writerId: ADMIN.sub, attachments: [ATTACHMENT] }),
    } });
    expect(await screen.findByLabelText(/^이미지 첨부/)).toBeEnabled();
    expect(screen.getByRole('button', { name: '풍경.png 첨부 삭제' })).toBeEnabled();
    fireEvent.change(screen.getByLabelText(/^이미지 첨부/), { target: { files: [imageFile('바다.png')] } });
    expect(screen.getByRole('button', { name: '이미지 올리기' })).toBeEnabled();
  });

  it('둘째 사진 삭제를 거절하면 둘 다 유지하고 204를 받으면 첫째만 남긴다', async () => {
    const second = { ...ATTACHMENT, id: 9, originalFilename: '바다.png' };
    const removeSecond = 'DELETE /api/v1/attachments/9';
    let attachments = [ATTACHMENT, second];
    let finish!: (reply: Reply) => void;
    const pending = new Promise<Reply>((resolve) => { finish = resolve; });
    const erase = vi.fn((_: InternalAxiosRequestConfig): Reply | Promise<Reply> => fail(403, 'P002'));
    await renderApp('/posts/1', { as: ME, extra: {
      [DETAIL]: () => ok({ ...POST_DETAIL, attachments }),
      [IMAGE_DELETE]: erase,
      [removeSecond]: erase,
    } });
    const remove = await screen.findByRole('button', { name: '바다.png 첨부 삭제' });
    fireEvent.click(remove);
    await until(['P002', '글 작성자만 첨부 이미지를 삭제할 수 있습니다.'], main);
    expect(requests.filter((r) => r.startsWith('DELETE '))).toEqual([removeSecond]);
    expect(screen.getByAltText('풍경.png')).toBeVisible();
    expect(screen.getByAltText('바다.png')).toBeVisible();
    erase.mockImplementationOnce(() => pending);
    fireEvent.click(remove);
    await waitFor(() => expect(erase).toHaveBeenCalledTimes(2));
    expect(screen.getByAltText('바다.png')).toBeVisible();
    attachments = [ATTACHMENT];
    await act(async () => finish(NO_CONTENT));
    await waitFor(() => expect(screen.queryByAltText('바다.png')).toBeNull());
    expect(screen.getByAltText('풍경.png')).toBeVisible();
    expect(requests.filter((r) => r.startsWith('DELETE '))).toEqual([removeSecond, removeSecond]);
    for (const [config] of erase.mock.calls) expect(config.headers.Authorization).toBe(`Bearer ${tokenOf(ME)}`);
  });
});

describe('답글과 최상위 댓글 (F-14)', () => {
  it('최상위 수와 활성 수를 구별하고 답글을 부모별 등록순으로 보여 준다', async () => {
    await renderApp('/posts/1', { as: ME, extra: THREADS });
    await until(['남은 답글', '최상위 댓글 2개'], main);
    expect(section(/^첫 글/).querySelector('header')).toHaveTextContent('댓글 4');
    const panel = section(/^댓글 4$/);
    const parent = commentItem();
    const deleted = screen.getByText('삭제된 댓글입니다').closest('li')!;
    expect(within(parent).getByRole('list', { name: '답글' })).toHaveTextContent(/먼저 단 답글.*다음 답글/);
    expect(within(deleted).getByText('남은 답글')).toBeVisible();
    expect(within(deleted).getAllByRole('link')).toHaveLength(1);
    expect(within(deleted).queryAllByRole('button')).toHaveLength(0);
    expect(within(panel).getAllByRole('button', { name: '답글 쓰기' })).toHaveLength(1);
    const own = within(screen.getByText(MY_REPLY.content).closest('li')!);
    expect(own.getByRole('button', { name: '수정' })).toBeVisible();
    expect(own.getByRole('button', { name: '삭제' })).toBeVisible();
    expect(own.queryByRole('button', { name: '답글 쓰기' })).toBeNull();
    expect(within(screen.getByText(OTHER_REPLY.content).closest('li')!).queryAllByRole('button')).toHaveLength(0);
  });

  it.each([[400, 'CM003'], [404, 'CM001'], [404, 'P001']] as const)(
    '답글 등록이 %i %s이면 그 부모의 입력란에 안내와 입력을 남긴다',
    async (status, code) => {
      const send = vi.fn((_: InternalAxiosRequestConfig) => fail(status, code));
      await renderApp('/posts/1', { as: ME, extra: { 'POST /api/v1/posts/1/comments': send } });
      const input = await openReply();
      type(input, '작성하던 답글');
      const form = input.closest('form')!;
      fireEvent.submit(form);
      await waitFor(() => expect(form.querySelector(`[data-error-code="${code}"]`)).toBeVisible());
      expect(form).toHaveTextContent(ERROR_SENTENCES[code].text);
      expect(input).toHaveValue('작성하던 답글');
      expect(JSON.parse(send.mock.calls[0][0].data)).toEqual({ content: '작성하던 답글', parentId: 5 });
    },
  );

  it('답글 입력 오류는 입력칸과 잇고 취소하면 요약에 한 번만 남긴다', async () => {
    const message = '댓글은 1~500자여야 합니다.';
    await renderApp('/posts/1', {
      as: ME,
      extra: { 'POST /api/v1/posts/1/comments': () => fail(400, 'C001', [{ field: 'content', message }]) },
    });
    const input = await openReply();
    fireEvent.submit(input.closest('form')!);
    await until([message], main);
    expect(input).toHaveAccessibleDescription(message);
    expect(screen.getAllByText(message)).toHaveLength(1);
    fireEvent.click(within(commentItem()).getByRole('button', { name: '취소' }));
    expect(input).not.toBeInTheDocument();
    expect(screen.getByText(message)).toBeVisible();
  });
});

/** 제품 이름은 「게시판」이다 — 사용자가 2026-10-28 에 정했다(CLAUDE.md). 저장소 이름을 화면에 쓰지 않는다. */
describe('제품 이름', () => {
  it('index.html 의 <title> 이 제품 이름이고 검사 목록에 걸리지 않는다', () => {
    const title = /<title>(.*?)<\/title>/.exec(indexHtml)?.[1] ?? '';
    expect(title).toBe('게시판');
    expect(internalCopyIn(title)).toEqual([]);
  });

  it('머리글 로고가 제품 이름이고 링크가 아니다 — 「게시판」 링크는 탐색의 하나다', async () => {
    await renderApp('/posts');
    await until([POST.title], main);

    expect(banner().firstElementChild).toHaveTextContent(/^게시판$/);
    expect(within(banner()).getAllByRole('link', { name: '게시판' })).toHaveLength(1);
    expect(within(banner()).getByRole('navigation')).toContainElement(
      within(banner()).getByRole('link', { name: '게시판' }),
    );
  });
});

/* ───────── 복구 안내 ───────── */

/** 복구 링크 — 문구가 아니라 가는 곳으로 찾는다. */
const linksTo = (href: string, el: Element = document.body) =>
  [...el.querySelectorAll('a')].filter((a) => a.getAttribute('href') === href);

describe('복구 안내', () => {
  it('프로필이 아직 없으면 프로필 등록으로 — 마이페이지와 머리글', async () => {
    await renderApp('/me', { as: ME, extra: NO_PROFILE });
    await until([MY_PROFILE.M001.text], main);

    expect(linksTo('/signup/profile', main())).toHaveLength(1);
    expect(linksTo('/signup/profile', banner())).toHaveLength(1);
    expect(codeShown('M001')).toBeVisible();
  });

  it('프로필이 아직 없으면 — 다른 화면에서도 머리글이 프로필 등록으로 안내하고 코드를 남긴다', async () => {
    await renderApp('/posts', { as: ME, extra: NO_PROFILE });
    await until([MY_PROFILE.M001.text], banner);

    expect(linksTo('/signup/profile', banner())).toHaveLength(1);
    expect(banner().querySelector('[data-error-code="M001"]')).toBeVisible();
  });

  it.each([
    [
      '글쓰기',
      '/posts/new',
      { 'POST /api/v1/posts': () => fail(403, 'S002') },
      () => fireEvent.submit(main().querySelector('form')!),
    ],
    [
      '댓글 작성',
      '/posts/1',
      { 'POST /api/v1/posts/1/comments': () => fail(403, 'S002') },
      async () => {
        await until([COMMENT.content]);
        type(commentDraft(), '새 댓글');
        fireEvent.submit(commentDraft().closest('form')!);
      },
    ],
  ] as const)('%s 의 S002 — 프로필 등록으로', async (_, path, extra, act) => {
    await renderApp(path, { as: ME, extra });
    await until(['테스트닉'], banner);
    await act();
    await until([ERROR_SENTENCES.S002.text], main);

    expect(linksTo('/signup/profile', main())).toHaveLength(1);
    expect(codeShown('S002')).toBeVisible();
  });

  /**
   * 탈퇴한 프로필은 다시 등록할 수 없다(409 `M007`, api-contract.md §3). `M001`·`S002` 만으로는 미등록과 갈리지 않으므로 화면이
   * 공개 조회의 `deleted` 를 묻는다(§3.1). 답을 받기 전이나 받지 못했으면 지금까지의 안내를 쓴다 — 미등록이 훨씬 흔하고, 등록을
   * 눌러도 `M007` 의 안내가 잇는다.
   */
  describe('탈퇴한 프로필', () => {
    it('마이페이지와 머리글 — 프로필 등록으로 보내지 않고 새 계정으로 안내한다. 코드는 남는다', async () => {
      await renderApp('/me', { as: ME, extra: WITHDRAWN_PROFILE_ROUTES });
      await waitFor(() => expect(main().querySelector('[data-error-code="M001"]')).toBeVisible());

      await waitFor(() => expect(linksTo('/signup/profile')).toEqual([]));
      expect(main()).not.toHaveTextContent(MY_PROFILE.M001.text);
      expect(banner()).not.toHaveTextContent(MY_PROFILE.M001.text);
      expect(main()).toHaveTextContent(WITHDRAWN_PROFILE.M001.text);
      expect(linksTo('/signup', main())).toHaveLength(1);
      expect(linksTo('/signup', banner())).toHaveLength(1);
      expect(banner().querySelector('[data-error-code="M001"]')).toBeVisible();
    });

    it.each([
      ['글쓰기', '/posts/new', { 'POST /api/v1/posts': () => fail(403, 'S002') }, () => fireEvent.submit(main().querySelector('form')!)],
      [
        '댓글 작성',
        '/posts/1',
        { 'POST /api/v1/posts/1/comments': () => fail(403, 'S002') },
        async () => {
          await until([COMMENT.content]);
          type(commentDraft(), '새 댓글');
          fireEvent.submit(commentDraft().closest('form')!);
        },
      ],
    ] as const)('%s 의 S002 — 프로필 등록으로 보내지 않고 새 계정으로 안내한다', async (_, path, extra, act) => {
      await renderApp(path, {
        as: ME,
        extra: { ...extra, 'GET /api/v1/members/7': WITHDRAWN_PROFILE_ROUTES['GET /api/v1/members/7'] },
      });
      await until(['테스트닉'], banner);
      await act();
      await waitFor(() => expect(codeShown('S002')).toBeVisible());

      await waitFor(() => expect(linksTo('/signup/profile')).toEqual([]));
      expect(main()).not.toHaveTextContent(ERROR_SENTENCES.S002.text);
      expect(main()).toHaveTextContent(WITHDRAWN_PROFILE.S002.text);
      expect(linksTo('/signup', main())).toHaveLength(1);
    });

    it('S002 실패가 남은 글 상세에서 세션이 끝나면 — 계정 번호 없이 공개 조회를 묻지 않는다', async () => {
      await renderApp('/posts/1', {
        as: ME,
        extra: {
          'POST /api/v1/posts/1/comments': () => fail(403, 'S002'),
          'GET /api/v1/members/7': WITHDRAWN_PROFILE_ROUTES['GET /api/v1/members/7'],
        },
      });
      await until(['테스트닉'], banner);
      await until([COMMENT.content]);
      type(commentDraft(), '새 댓글');
      fireEvent.submit(commentDraft().closest('form')!);
      await waitFor(() => expect(codeShown('S002')).toBeVisible());
      await waitFor(() => expect(requests).toContain('GET /api/v1/members/7'));
      const { useAuthStore } = await import('@/stores/authStore');

      act(() => useAuthStore.getState().clear());

      // 그 자리에 머문 화면이 토큰 없이 다시 물어 다 그렸다. 실패 안내는 남아 있다 — 그 코드로 뜻을 고르는 조회가 살아 있다.
      await until([COMMENT.content]);
      await waitFor(() => expect(within(banner()).getByRole('link', { name: '로그인' })).toBeInTheDocument());
      expect(codeShown('S002')).toBeVisible();
      expect(requests.filter((key) => key.startsWith('GET /api/v1/members/n'))).toEqual([]);
    });

    it.each([
      ['없음(404 M001)', () => fail(404, 'M001')],
      ['탈퇴가 아님', () => ok({ accountId: 7, nickname: '테스트닉', createdAt: '2026-10-01T09:00:00', deleted: false })],
      ['응답 없음', (): Reply => 'no-response'],
      ['서버 오류', () => fail(500, 'C005')],
    ] as const)('공개 조회의 답이 %s 이면 — 미등록의 안내를 쓴다', async (_, reply) => {
      await renderApp('/me', { as: ME, extra: { ...NO_PROFILE, 'GET /api/v1/members/7': reply } });
      await until([MY_PROFILE.M001.text], main);
      await waitFor(() => expect(requests).toContain('GET /api/v1/members/7'));

      expect(linksTo('/signup/profile', main())).toHaveLength(1);
      expect(linksTo('/signup')).toEqual([]);
    });

    it('프로필이 있으면 — 공개 조회를 더 부르지 않는다', async () => {
      await renderApp('/posts', { as: ME });
      await until(['테스트닉'], banner);
      await until([POST.title], main);

      expect(requests).not.toContain('GET /api/v1/members/7');
    });

    it('남의 프로필 조회의 M001 은 내 프로필의 일이 아니다 — 내 프로필을 공개 조회로 묻지 않는다', async () => {
      await renderApp('/members/99', { as: ME, extra: { 'GET /api/v1/members/99': () => fail(404, 'M001') } });
      await until([ERROR_SENTENCES.M001.text], main);
      await until(['테스트닉'], banner);

      expect(requests).not.toContain('GET /api/v1/members/7');
    });

    it('등록이 M007 이면 — 막다른 길이 아니다. 새 계정으로 가는 길을 보이고 코드를 남긴다', async () => {
      await renderApp('/signup/profile', {
        as: ME,
        extra: { ...NO_PROFILE, 'POST /api/v1/members': () => fail(409, 'M007') },
      });
      fireEvent.submit(main().querySelector('form')!);

      await waitFor(() => expect(codeShown('M007')).toBeVisible());
      expect(linksTo('/signup', main())).toHaveLength(1);
      expect(main()).toHaveTextContent(ERROR_SENTENCES.M007.text);
      expect(hits()).toEqual([]);
    });
  });

  it.each(['A001', 'A002'])('%s — 로그인으로', async (code) => {
    await renderApp('/posts/mine', { as: ME, extra: { 'GET /api/v1/posts/me': () => fail(401, code) } });
    await until([ERROR_SENTENCES[code].text], main);

    expect(linksTo('/login', main())).toHaveLength(1);
    expect(codeShown(code)).toBeVisible();
  });

  it('A003 — 재발급도 거부되면 로그인으로. 세션이 끝나 작성란이 사라져도 안내는 남는다', async () => {
    await renderApp('/posts/1', {
      as: ME,
      extra: {
        'POST /api/v1/posts/1/comments': () => fail(401, 'A003'),
        'POST /api/v1/auth/reissue': () => fail(401, 'A002'),
      },
    });
    await until([COMMENT.content]);
    type(commentDraft(), '새 댓글');
    fireEvent.submit(commentDraft().closest('form')!);

    await until([ERROR_SENTENCES.A003.text], main);
    expect(requests).toContain('POST /api/v1/auth/reissue');
    // 재발급이 거부되어 토큰이 비었다 — 작성란 대신 로그인 안내가 그려진 화면이다.
    await until(['댓글을 쓰려면'], main);
    expect(linksTo('/login', main()).length).toBeGreaterThanOrEqual(1);
    expect(within(main()).getByRole('link', { name: '로그인하기' })).toHaveAttribute('href', '/login');
    expect(codeShown('A003')).toBeVisible();
  });

  it('S001 — 잠시 후 다시 시도하게 한다', async () => {
    await renderApp('/posts/new', { as: ME, extra: { 'POST /api/v1/posts': () => fail(503, 'S001') } });
    await until(['새 글']);
    fireEvent.submit(main().querySelector('form')!);

    await until([ERROR_SENTENCES.S001.text], main);
    expect(main()).toHaveTextContent('잠시 후 다시 시도');
    expect(codeShown('S001')).toBeVisible();
  });
});

/**
 * 보호된 화면은 토큰이 비면 로그인으로 가며 그 화면의 오류를 잃는다. 그 실패를 로그인 화면이 이어 보이는지 본다 —
 * 세션을 끝낸 실패, 새로고침 복원의 거부·응답 없음. 영속된 Refresh Token 이 처음부터 없으면(그냥 비로그인) 보일 것이
 * 없다. 토큰을 지우고 남기는 판단은 src/stores/authStore.test.tsx 가 잠근다.
 */
describe('보호된 화면에서 세션이 끝나 로그인으로 갈 때', () => {
  const ENDED = '로그인 상태를 이어가지 못했습니다.';
  /** 로그인 화면의 이유 상자 — 그 안내 문장을 담은 줄의 다음 상자다. */
  const reasonBox = () => screen.getByText(ENDED).parentElement!;
  const atLogin = () => waitFor(() => expect(window.location.pathname).toBe('/login'));

  it.each([
    [
      '글쓰기',
      '/posts/new',
      { 'POST /api/v1/posts': () => fail(401, 'A003') },
      async () => {
        await until(['새 글']);
        fireEvent.submit(main().querySelector('form')!);
      },
    ],
    [
      '마이페이지 닉네임 수정',
      '/me',
      { 'PATCH /api/v1/members/me': () => fail(401, 'A003') },
      async () => {
        await until(['테스트닉'], main);
        fireEvent.submit(screen.getByLabelText(/^새 닉네임/).closest('form')!);
      },
    ],
  ] as const)('%s 이 401 A003 이고 재발급도 거부되면 — 로그인 화면이 그 실패를 문장과 코드로 이어 보인다', async (_, path, extra, act) => {
    await renderApp(path, {
      as: ME,
      strict: true,
      extra: { ...extra, 'POST /api/v1/auth/reissue': () => fail(401, 'A002') },
    });
    await act();

    await atLogin();
    await until([ENDED, ERROR_SENTENCES.A003.text], main);
    expect(within(reasonBox()).getByText('A003')).toBeVisible();
    // 이미 로그인 화면이다 — 로그인으로 가는 링크를 두지 않는다. 다시 로그인은 문장과 이 화면의 폼이 안내한다.
    expect(within(reasonBox()).queryByRole('link')).toBeNull();
    expect(hits()).toEqual([]);
  });

  it.each([
    ['거부되면 — 그 코드를 보인다', () => fail(401, 'A002'), ERROR_SENTENCES.A002.text, 'A002'],
    ['응답이 없으면 — 연결 실패 문장을 보인다', (): Reply => 'no-response', NO_RESPONSE, null],
  ] as const)('새로고침 복원이 %s', async (_, reply, sentence, code) => {
    await loggedInOnPreviousPage();
    await renderApp('/me', { strict: true, extra: { 'POST /api/v1/auth/reissue': reply } });

    await atLogin();
    await until([ENDED, sentence], main);
    if (code) expect(within(reasonBox()).getByText(code)).toBeVisible();
    else expect(document.querySelector('[data-error-code]')).toBeNull();
    expect(hits()).toEqual([]);
  });

  it('로그인 화면을 연 채로 복원이 실패해도 — 그 뒤에 남은 이유를 받아 보인다', async () => {
    await loggedInOnPreviousPage();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    await renderApp('/login', {
      strict: true,
      extra: {
        'POST /api/v1/auth/reissue': async () => {
          await gate;
          return fail(401, 'A002');
        },
      },
    });
    await until(['계정이 없으면'], main);
    expect(main()).not.toHaveTextContent(ENDED);

    release();

    await until([ENDED, ERROR_SENTENCES.A002.text], main);
    expect(within(reasonBox()).getByText('A002')).toBeVisible();
  });

  it('영속된 Refresh Token 이 처음부터 없으면 — 그냥 비로그인이라 아무 이유도 보이지 않는다', async () => {
    await renderApp('/me', { strict: true });

    await atLogin();
    await until(['계정이 없으면'], main);
    expect(main()).not.toHaveTextContent(ENDED);
    expect(document.querySelector('.bg-danger-50')).toBeNull();
    expect(requests).toEqual([]);
  });

  it('한 번 보이고 나면 지운다 — 다른 화면에 갔다 다시 와도 보이지 않는다', async () => {
    await loggedInOnPreviousPage();
    await renderApp('/me', { strict: true, extra: { 'POST /api/v1/auth/reissue': () => fail(401, 'A002') } });
    await atLogin();
    await until([ENDED], main);

    fireEvent.click(within(banner()).getByRole('link', { name: '게시판' }));
    await until([POST.title], main);
    fireEvent.click(within(banner()).getByRole('link', { name: '로그인' }));
    await until(['계정이 없으면'], main);

    expect(main()).not.toHaveTextContent(ENDED);
  });
});

/**
 * 공개 화면은 토큰이 비어도 로그인으로 가지 않는다 — 머리글 요청만으로 세션이 끝나면 이유를 보일 화면이 없어 다음 로그인 화면
 * 방문에야 보였다. 그 자리의 머리글 아래에서 보인다. 머리글의 로그인 칸과 본문은 그 실패로 바뀌는 자리라 그 안에 두지 않는다.
 */
describe('공개 화면에서 세션이 끝날 때', () => {
  const ENDED = '로그인 상태를 이어가지 못했습니다.';
  const notice = () => screen.getByRole('alert');
  const ended = () => waitFor(() => expect(notice()).toHaveTextContent(ENDED));

  /** 머리글 요청만으로 세션이 끝난다 — 화면은 공개 화면이고 다른 요청은 성공한다. */
  const HEADER_ENDS_SESSION: Routes = {
    'GET /api/v1/members/me': () => fail(401, 'A003'),
    'POST /api/v1/auth/reissue': () => fail(401, 'A002'),
  };

  it.each([
    ['목록', '/posts', [POST.title]],
    ['글 상세', '/posts/1', [POST_DETAIL.content]],
    ['작성자 프로필', '/members/7', ['테스트닉']],
    ['가입', '/signup', ['계정 만들기']],
    ['이메일 인증', VERIFY_LINK, ['이메일 인증하기']],
    ['인증 메일 다시 받기', '/verify-email/resend', ['인증 메일 보내기']],
    ['비밀번호 재설정', RESET_LINK, ['비밀번호 바꾸기']],
    ['비밀번호 찾기', '/reset-password/request', ['재설정 메일 보내기']],
  ])('%s — 새로고침 복원이 거부되면 화면을 그대로 두고 그 자리에서 이유를 보인다', async (_, path, drawn) => {
    await loggedInOnPreviousPage();
    await renderApp(path, { strict: true, extra: { 'POST /api/v1/auth/reissue': () => fail(401, 'A002') } });

    await ended();
    await until(drawn, main);
    expect(notice()).toHaveTextContent(ERROR_SENTENCES.A002.text);
    expect(within(notice()).getByText('A002')).toBeVisible();
    expect(within(notice()).getByRole('link', { name: '로그인하기' })).toHaveAttribute('href', '/login');
    // 그 자리다 — 인증 화면은 연 주소의 fragment 만 지운다.
    expect(window.location.pathname).toBe(path.split('#')[0]);
    expect(hits()).toEqual([]);
    expect(plainEndings()).toEqual([]);
  });

  it('머리글 요청만으로 끝나도 — 그 자리에서 보인다. 그 실패가 바꾸는 머리글의 칸과 본문 밖이다', async () => {
    await renderApp('/posts', { as: ME, strict: true, extra: HEADER_ENDS_SESSION });

    await ended();
    expect(notice()).toHaveTextContent(ERROR_SENTENCES.A003.text);
    expect(within(notice()).getByText('A003')).toBeVisible();
    expect(banner()).not.toContainElement(notice());
    expect(main()).not.toContainElement(notice());
    await waitFor(() => expect(within(banner()).getByRole('link', { name: '로그인' })).toBeInTheDocument());
    expect(window.location.pathname).toBe('/posts');
  });

  it('새로고침 복원에 응답이 없어도 — 그 탭은 세션을 잇지 못했다. 연결 실패 문장을 보이고 코드 자리가 없다', async () => {
    await loggedInOnPreviousPage();
    await renderApp('/posts', { strict: true, extra: { 'POST /api/v1/auth/reissue': () => 'no-response' } });

    await ended();
    expect(notice()).toHaveTextContent(NO_RESPONSE);
    expect(notice().querySelector('[data-error-code]')).toBeNull();
    expect(sessionStorage.length).toBe(1);
  });

  it('새로고침 복원이 없는 주소를 만나도(404 C004) — 그 자리에서 보이고 다음 새로고침이 다시 묻는다', async () => {
    await loggedInOnPreviousPage();
    await renderApp('/posts', { strict: true, extra: { 'POST /api/v1/auth/reissue': () => fail(404, 'C004') } });

    await ended();
    expect(notice()).toHaveTextContent(ERROR_SENTENCES.C004.text);
    expect(within(notice()).getByText('C004')).toBeVisible();
    expect(sessionStorage.length).toBe(1);
  });

  it('로그인 화면으로 가도 다시 보이지 않는다 — 보이는 자리는 하나다', async () => {
    await renderApp('/posts', { as: ME, strict: true, extra: HEADER_ENDS_SESSION });
    await ended();

    fireEvent.click(within(notice()).getByRole('link', { name: '로그인하기' }));

    await waitFor(() => expect(window.location.pathname).toBe('/login'));
    await until(['계정이 없으면'], main);
    expect(document.body).not.toHaveTextContent(ENDED);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('다른 공개 화면으로 가면 사라지고 돌아와도 없다', async () => {
    await renderApp('/posts', { as: ME, strict: true, extra: HEADER_ENDS_SESSION });
    await ended();

    await waitFor(() => expect(within(banner()).getByRole('link', { name: '가입' })).toBeInTheDocument());
    fireEvent.click(within(banner()).getByRole('link', { name: '가입' }));
    await until(['계정 만들기'], main);
    expect(screen.queryByRole('alert')).toBeNull();

    fireEvent.click(within(banner()).getByRole('link', { name: '게시판' }));
    await until([POST.title], main);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.body).not.toHaveTextContent(ENDED);
  });

  it('보호된 화면에서는 머리글 아래에 보이지 않는다 — 로그인 화면이 이어 보인다', async () => {
    await loggedInOnPreviousPage();
    await renderApp('/me', { strict: true, extra: { 'POST /api/v1/auth/reissue': () => fail(401, 'A002') } });

    await waitFor(() => expect(window.location.pathname).toBe('/login'));
    await until([ENDED, ERROR_SENTENCES.A002.text], main);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('로그인 화면을 연 채로 복원이 실패해도 — 머리글 아래가 가져가지 않는다', async () => {
    await loggedInOnPreviousPage();
    await renderApp('/login', { strict: true, extra: { 'POST /api/v1/auth/reissue': () => fail(401, 'A002') } });

    await until([ENDED, ERROR_SENTENCES.A002.text], main);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('재발급이 응답하지 못해 세션이 끝나지 않았으면 — 보일 것이 없다', async () => {
    await renderApp('/posts', {
      as: ME,
      extra: { 'GET /api/v1/members/me': () => fail(401, 'A003'), 'POST /api/v1/auth/reissue': () => 'no-response' },
    });

    await waitFor(() => expect(banner().querySelector('[data-error-code="A003"]')).toBeVisible());
    await until([POST.title], main);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('같은 코드의 다른 뜻', () => {
  it.each([
    ['비로그인', undefined],
    ['로그인 — 내 프로필은 있다', ME],
  ] as const)('남의 프로필 조회의 M001 (%s) — 프로필 등록 안내가 없다', async (_, as) => {
    await renderApp('/members/99', { as, extra: { 'GET /api/v1/members/99': () => fail(404, 'M001') } });
    await until([ERROR_SENTENCES.M001.text], main);
    if (as) await until(['테스트닉'], banner);

    expect(linksTo('/signup/profile')).toEqual([]);
    expect(document.body).not.toHaveTextContent(MY_PROFILE.M001.text);
    expect(codeShown('M001')).toBeVisible();
  });
});

describe('사전에 없는 코드', () => {
  it('서버 메시지와 코드를 그대로 보여준다', async () => {
    await renderApp('/posts', { extra: { 'GET /api/v1/posts': () => fail(400, 'X999', [], '새로 생긴 오류입니다.') } });

    await until(['새로 생긴 오류입니다.'], main);
    expect(codeShown('X999')).toHaveTextContent(/^X999$/);
    expect(codeShown('X999')).toBeVisible();
  });
});

describe('응답 없음', () => {
  it('연결 실패 문장이 보이고 코드 자리가 없다', async () => {
    await renderApp('/posts', { extra: { 'GET /api/v1/posts': () => 'no-response' } });

    await until([NO_RESPONSE], main);
    expect(document.querySelector('[data-error-code]')).toBeNull();
    expect(hits()).toEqual([]);
  });
});

describe('글 수정 — 고칠 글을 받지 못함', () => {
  const cases: Array<[string, () => Reply, string, string | null]> = [
    ['P001', () => fail(404, 'P001'), ERROR_SENTENCES.P001.text, 'P001'],
    ['응답 없음', () => 'no-response', NO_RESPONSE, null],
  ];

  it.each(cases)('%s — 다른 화면과 같은 오류 상자를 보이고 폼을 그리지 않는다', async (_, reply, sentence, code) => {
    await renderApp('/posts/9/edit', { as: ME, extra: { 'GET /api/v1/posts/9': reply } });

    await until([sentence], main);
    if (code) expect(codeShown(code)).toBeVisible();
    else expect(document.querySelector('[data-error-code]')).toBeNull();
    expect(main().querySelector('form')).toBeNull();
    expect(hits()).toEqual([]);
  });
});

describe('오류 응답의 모양이 아닌 실패', () => {
  it('2xx 인데 data 가 없다(계약에 없는 응답) — 사용자 문장만 보이고 원문은 프로덕션에서 그리지 않는다', async () => {
    await renderApp('/posts', { extra: { 'GET /api/v1/posts': () => ok(null) } });

    await until([UNEXPECTED], main);
    expect(main()).not.toHaveTextContent('계약 위반 응답');
    expect(hits()).toEqual([]);
  });

  it('오류 본문이 없는 응답 — HTTP 상태가 코드 자리에 남는다', async () => {
    await renderApp('/posts', { extra: { 'GET /api/v1/posts': () => ({ status: 502, body: '<html>Bad Gateway</html>' }) } });

    await until([UNEXPECTED], main);
    expect(codeShown('HTTP 502')).toHaveTextContent(/^HTTP 502$/);
    expect(codeShown('HTTP 502')).toBeVisible();
    expect(hits()).toEqual([]);
  });
});

/* ───────── 필드 오류 ───────── */

/** 입력칸 옆 — 그 입력칸을 감싼 필드. `Field` 안이면 그 입력칸을 가리키는 label 의 부모, 아니면 입력칸의 부모다. */
const beside = (input: Element) => (input as HTMLInputElement).labels?.[0]?.parentElement ?? input.parentElement!;
/** 오류 상자(요약) — 그 문장을 담은 상자다. */
const summaryOf = (sentence: string) => screen.getByText(sentence).parentElement!;

interface FieldCase {
  name: string;
  path: string;
  extra: Routes;
  as?: Who;
  /** 그 오류를 내는 조작. 끝나면 입력칸마다 메시지를 돌려준다. */
  act: () => Promise<Array<[input: Element, message: string]>>;
}

const C001 = (fieldErrors: FieldErrors) => () => fail(400, 'C001', fieldErrors);

const FIELD_CASES: FieldCase[] = [
  {
    name: '가입 — 계정',
    path: '/signup',
    extra: {
      'POST /api/v1/accounts': C001([
        { field: 'email', message: '올바른 이메일 형식이 아닙니다.' },
        { field: 'password', message: '비밀번호는 8~20자의 영문, 숫자, 특수문자 조합이어야 합니다.' },
      ]),
    },
    act: async () => {
      fireEvent.submit(main().querySelector('form')!);
      await errorShown();
      return [
        [screen.getByLabelText(/^이메일/), '올바른 이메일 형식이 아닙니다.'],
        [screen.getByLabelText(/^비밀번호/), '비밀번호는 8~20자의 영문, 숫자, 특수문자 조합이어야 합니다.'],
      ];
    },
  },
  {
    name: '가입 — 이메일 중복 확인',
    path: '/signup',
    extra: { 'GET /api/v1/accounts/check-email': C001([{ field: 'email', message: '올바른 이메일 형식이 아닙니다.' }]) },
    act: async () => {
      fireEvent.click(screen.getByRole('button', { name: '중복 확인' }));
      await errorShown();
      return [[screen.getByLabelText(/^이메일/), '올바른 이메일 형식이 아닙니다.']];
    },
  },
  {
    name: '인증 메일 다시 받기',
    path: '/verify-email/resend',
    extra: { [RESEND]: C001([{ field: 'email', message: '올바른 이메일 형식이 아닙니다.' }]) },
    act: async () => {
      fireEvent.submit(main().querySelector('form')!);
      await errorShown();
      return [[screen.getByLabelText(/^이메일/), '올바른 이메일 형식이 아닙니다.']];
    },
  },
  {
    name: '비밀번호 찾기',
    path: '/reset-password/request',
    extra: { [REQUEST_RESET]: C001([{ field: 'email', message: '올바른 이메일 형식이 아닙니다.' }]) },
    act: async () => {
      fireEvent.submit(main().querySelector('form')!);
      await errorShown();
      return [[screen.getByLabelText(/^이메일/), '올바른 이메일 형식이 아닙니다.']];
    },
  },
  {
    name: '비밀번호 재설정',
    path: RESET_LINK,
    extra: {
      [CONFIRM_RESET]: C001([
        { field: 'newPassword', message: '비밀번호는 8~20자의 영문, 숫자, 특수문자 조합이어야 합니다.' },
      ]),
    },
    act: async () => {
      fireEvent.submit(main().querySelector('form')!);
      await errorShown();
      return [[screen.getByLabelText(/^새 비밀번호/), '비밀번호는 8~20자의 영문, 숫자, 특수문자 조합이어야 합니다.']];
    },
  },
  {
    name: '가입 — 프로필',
    path: '/signup/profile',
    as: ME,
    extra: { ...NO_PROFILE, 'POST /api/v1/members': C001([{ field: 'nickname', message: '닉네임은 2~10자여야 합니다.' }]) },
    act: async () => {
      fireEvent.submit(main().querySelector('form')!);
      await errorShown();
      return [[screen.getByLabelText(/^닉네임/), '닉네임은 2~10자여야 합니다.']];
    },
  },
  {
    name: '글쓰기',
    path: '/posts/new',
    as: ME,
    extra: {
      'POST /api/v1/posts': C001([
        { field: 'title', message: '제목은 1~200자여야 합니다.' },
        { field: 'content', message: '본문은 1~10000자여야 합니다.' },
      ]),
    },
    act: async () => {
      fireEvent.submit(main().querySelector('form')!);
      await errorShown();
      return [
        [screen.getByLabelText(/^제목/), '제목은 1~200자여야 합니다.'],
        [screen.getByLabelText(/^본문/), '본문은 1~10000자여야 합니다.'],
      ];
    },
  },
  {
    name: '댓글 작성',
    path: '/posts/1',
    as: ME,
    extra: { 'POST /api/v1/posts/1/comments': C001([{ field: 'content', message: '댓글은 1~500자여야 합니다.' }]) },
    act: async () => {
      await until([COMMENT.content]);
      fireEvent.submit(commentDraft().closest('form')!);
      await errorShown();
      return [[commentDraft(), '댓글은 1~500자여야 합니다.']];
    },
  },
  {
    name: '댓글 수정',
    path: '/posts/1',
    as: ME,
    extra: { 'PUT /api/v1/comments/5': C001([{ field: 'content', message: '댓글은 1~500자여야 합니다.' }]) },
    act: async () => {
      await until([COMMENT.content]);
      fireEvent.click(within(commentItem()).getByRole('button', { name: '수정' }));
      fireEvent.click(await screen.findByRole('button', { name: '저장' }));
      await errorShown();
      return [[within(commentItem()).getByRole('textbox'), '댓글은 1~500자여야 합니다.']];
    },
  },
  {
    name: '마이페이지 — 닉네임',
    path: '/me',
    as: ME,
    extra: { 'PATCH /api/v1/members/me': C001([{ field: 'nickname', message: '닉네임은 2~10자여야 합니다.' }]) },
    act: async () => {
      await until(['테스트닉'], main);
      const input = screen.getByLabelText(/^새 닉네임/);
      fireEvent.submit(input.closest('form')!);
      await errorShown();
      return [[input, '닉네임은 2~10자여야 합니다.']];
    },
  },
  {
    name: '마이페이지 — 비밀번호 변경',
    path: '/me',
    as: ME,
    extra: {
      'PATCH /api/v1/accounts/me/password': C001([
        { field: 'currentPassword', message: '현재 비밀번호를 입력해주세요.' },
        { field: 'newPassword', message: '비밀번호는 8~20자의 영문, 숫자, 특수문자 조합이어야 합니다.' },
      ]),
    },
    act: async () => {
      await until([ACCOUNT.email], main);
      const panel = section(/^비밀번호 변경/);
      fireEvent.submit(panel.querySelector('form')!);
      await errorShown();
      return [
        [within(panel).getByLabelText(/^현재 비밀번호/), '현재 비밀번호를 입력해주세요.'],
        [within(panel).getByLabelText(/^새 비밀번호/), '비밀번호는 8~20자의 영문, 숫자, 특수문자 조합이어야 합니다.'],
      ];
    },
  },
  {
    name: '마이페이지 — 탈퇴',
    path: '/me',
    as: ME,
    extra: { 'DELETE /api/v1/accounts/me': C001([{ field: 'password', message: '비밀번호를 입력해주세요.' }]) },
    act: async () => {
      await until([ACCOUNT.email], main);
      const panel = section(/^탈퇴/);
      fireEvent.submit(panel.querySelector('form')!);
      await errorShown();
      return [[within(panel).getByLabelText(/^현재 비밀번호/), '비밀번호를 입력해주세요.']];
    },
  },
];

describe('입력칸이 있는 필드의 오류', () => {
  it.each(FIELD_CASES)('$name — 그 입력칸 옆에 보이고 요약에는 없다', async ({ path, as, extra, act }) => {
    await renderApp(path, { as, extra });

    const pairs = await act();

    const summary = summaryOf(ERROR_SENTENCES.C001.text);
    for (const [input, message] of pairs) {
      expect(within(beside(input)).getByText(message)).toBeInTheDocument();
      expect(summary).not.toHaveTextContent(message);
    }
    expect(codeShown('C001')).toBeVisible();
  });
});

describe('입력칸이 없는 필드의 오류', () => {
  it('댓글 수정에 실패한 뒤 수정을 취소해 입력칸이 사라지면 — 그 필드 오류는 요약에 남는다', async () => {
    await renderApp('/posts/1', {
      as: ME,
      extra: { 'PUT /api/v1/comments/5': C001([{ field: 'content', message: '댓글은 1~500자여야 합니다.' }]) },
    });
    await until([COMMENT.content]);
    fireEvent.click(within(commentItem()).getByRole('button', { name: '수정' }));
    fireEvent.click(await screen.findByRole('button', { name: '저장' }));
    await until(['댓글은 1~500자여야 합니다.'], main);

    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: '저장' })).toBeNull());

    expect(summaryOf(ERROR_SENTENCES.C001.text)).toHaveTextContent('댓글은 1~500자여야 합니다.');
  });

  it('목록의 page — 요약에 보인다', async () => {
    await renderApp('/posts', {
      extra: { 'GET /api/v1/posts': C001([{ field: 'page', message: '0 이상이어야 합니다' }]) },
    });

    await until([ERROR_SENTENCES.C001.text], main);
    expect(summaryOf(ERROR_SENTENCES.C001.text)).toHaveTextContent('0 이상이어야 합니다');
  });

  it('입력칸이 있는 필드와 섞여도 — 입력칸이 없는 쪽은 요약에, 있는 쪽은 그 옆에', async () => {
    await renderApp('/posts/new', {
      as: ME,
      extra: {
        'POST /api/v1/posts': C001([
          { field: 'title', message: '제목은 1~200자여야 합니다.' },
          { field: 'tags', message: '태그는 받지 않습니다.' },
        ]),
      },
    });
    await until(['새 글']);
    fireEvent.submit(main().querySelector('form')!);
    await until([ERROR_SENTENCES.C001.text], main);

    const summary = summaryOf(ERROR_SENTENCES.C001.text);
    expect(summary).toHaveTextContent('태그는 받지 않습니다.');
    expect(summary).not.toHaveTextContent('제목은 1~200자여야 합니다.');
    expect(within(beside(screen.getByLabelText(/^제목/))).getByText('제목은 1~200자여야 합니다.')).toBeInTheDocument();
  });
});
