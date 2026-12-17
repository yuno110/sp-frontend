import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Locator, Page, Request, Response } from '@playwright/test';
import { allowed, expect, test, type Traffic } from './fixtures.ts';

/**
 * 실제 서비스와의 화면 흐름 (sp-docs/plan/phase2.md §7.2 F-06, sp-docs/plan/phase2-frontend-integration.md F-16).
 * 세 서비스를 `local` 프로파일로 띄운 뒤 `pnpm test:e2e:live` 로 돈다. 이 테스트는 서비스를 띄우거나 내리지 않고 DB 를 만지지 않는다.
 *
 * 흐름마다 계정을 화면으로 만들고(가입) 끝에 화면으로 탈퇴한다 — 탈퇴가 그 계정을 지우는 길이다. 이메일은 `EMAIL_PREFIX` 로
 * 시작하고 실행마다 다르므로 같은 스위트를 다시 돌릴 수 있다. 남는 행(탈퇴한 계정·프로필, 지운 글·댓글, 중간에 실패한 흐름의
 * 계정)은 그 접두어로 찾아 사람이 정리한다(README 「e2e 가 남긴 데이터」).
 *
 * 가입은 인증 메일의 링크로 인증한 뒤에 로그인한다(F-08). 메일은 Mailpit 이 받는다 — auth 의 `local` 메일 설정이 가리키는 그
 * Mailpit 이 떠 있어야 한다(README 「실제 서비스와의 e2e」).
 *
 * 입력칸은 라벨 이름으로, 버튼과 링크는 보이는 이름으로 찾는다. 화면을 옮기는 것은 링크와 버튼이다 — 주소창(`page.goto`)은
 * 흐름의 첫 화면, 새로고침, 주소를 직접 여는 경우(메일의 링크를 여는 것도 그렇다)에만 쓴다.
 */

/** e2e 가 만든 계정의 이메일 접두어. README 의 정리 절차가 이것으로 찾는다 — 바꾸면 그 절차도 고친다. */
const EMAIL_PREFIX = 'e2e-live-';
/** 테스트 값이다. sp-docs/requirements/member.md §2 의 규칙(8~20자, 영문·숫자·특수문자)에 맞는다. */
const PASSWORD = 'Passw0rd!';

interface Account {
  email: string;
  nickname: string;
}

/** 영문 소문자·숫자 일곱 자 — 실행마다 다르다. */
const unique = () => Math.random().toString(36).slice(2, 9).padEnd(7, '0');

/** 닉네임은 2~10자, 한글·영문·숫자다(sp-docs/requirements/member.md §2). 다른 계정과 겹치지 않아야 한다(409). */
const newNickname = () => `e2e${unique()}`;

/** 이메일에 시각을 넣어 같은 실행의 계정이 이웃하게 한다. */
const newAccount = (): Account => ({
  email: `${EMAIL_PREFIX}${Date.now().toString(36)}${unique()}@example.com`,
  nickname: newNickname(),
});

const main = (page: Page) => page.getByRole('main');
const banner = (page: Page) => page.getByRole('banner');
/** 본문의 제목(h1·패널 제목). heading 역할로 찾는다 — 같은 글자의 링크가 다른 화면에 있다(로그인 화면의 「인증 메일 다시 받기」). */
const heading = (page: Page, name: string) => main(page).getByRole('heading', { name, exact: true });

/**
 * 화면을 옮긴 뒤 도착한 화면에 선다 — 주소가 맞고, 그 화면의 표지(`landmark`)가 보일 때까지 기다린다(F-19).
 *
 * 주소가 맞아도 화면은 아직 앞 화면일 수 있다. 라우터는 주소를 먼저 바꾸고 화면은 그 뒤에 전환으로 그린다 — `RouterProvider` 는
 * `useTransitions` 를 받지 않으면 새 상태를 `React.startTransition` 안에서 넣고(이 앱은 주지 않는다 — `src/App.tsx`), 그 전환이
 * 커밋될 때까지 앞 화면이 DOM 에 남는다. 그 사이에 찾은 요소는 앞 화면의 것일 수 있다 — 2026-12-15 「인증 전 로그인」 의 재발송 단계가
 * 「이메일」 을 로그인 화면의 칸에 채웠고, 요청은 그 뒤 그려진 재발송 화면의 빈 칸으로 나갔다(sp-docs/plan/phase1.md 의 D-62).
 * `flushSync` 를 준 이동(로그아웃·탈퇴 뒤의 `/login` — `src/components/Layout.tsx`·`src/pages/MyPage.tsx`)은 예외다 —
 * `RouterProvider` 가 그것을 `useTransitions` 보다 먼저 보고 로그인 화면을 동기로 그려, 주소가 맞을 때 앞 화면은 이미 내려가 있다.
 *
 * 표지는 도착한 화면에만 있는 요소다. 그 화면으로 오는 모든 앞 화면에 없는 것을 고른다 — 도우미 안의 부름은 부르는 흐름마다 앞
 * 화면이 다르다. 전환은 한 번의 커밋으로 화면을 바꾸므로 표지가 보이면 앞 화면은 내려가 있다. 앞 화면에도 있는 요소(예: 재발송 화면의
 * 「이메일」 칸)를 표지로 삼으면 같은 경합이 남는다. 같은 화면으로 가는 전환은 앞 화면이 곧 도착한 화면이다.
 */
const at = async (page: Page, path: string | RegExp, landmark: Locator) => {
  await page.waitForURL((url) => (typeof path === 'string' ? url.pathname === path : path.test(url.pathname)));
  await expect(landmark, `${String(path)} 에 도착한 화면의 표지`).toBeVisible();
};
const panel = (page: Page, title: string) =>
  main(page).locator('section').filter({ has: page.getByRole('heading', { name: title, exact: true }) });
/** 글 상세의 글 칸 — 제목(h1)이 있는 칸이다. 댓글 칸에도 「수정」·「삭제」가 있어 버튼을 이 안에서 찾는다. */
const postPanel = (page: Page) => main(page).locator('section').filter({ has: page.getByRole('heading', { level: 1 }) });
/** 그 메서드·경로의 다음 응답 — 기다리기 시작한 뒤에 온 것이다. 쿼리는 보지 않는다. */
const nextResponse = (page: Page, method: string, path: string) =>
  page.waitForResponse((r) => r.request().method() === method && new URL(r.url()).pathname === path);
const nextGet = (page: Page, path: string) => nextResponse(page, 'GET', path);
/** 글 목록 화면이 보낼 다음 목록 GET — 그 요청의 board 주소와 Access Token 을 `commentOutside` 가 쓴다. 화면을 열기 전에 부른다. */
const nextListSent = (page: Page) =>
  page.waitForRequest((r) => r.method() === 'GET' && new URL(r.url()).pathname === '/api/v1/posts');

/**
 * 글 목록 화면의 다음 두 GET 이 끝난다 — 목록과 최근 공지다. 화면은 둘을 같은 경로로 함께 묻고(F-12) 쿼리의 `category` 로 갈린다.
 * 문서를 옮기면(`page.goto`·새로고침) 도는 요청이 끊겨 실패한 요청으로 남으므로, 목록 화면 뒤에 문서를 옮기는 흐름은 이것을 기다린다.
 * 화면을 열기 전에 부른다.
 */
const nextLists = (page: Page) =>
  Promise.all(
    [false, true].map(async (notices) => {
      const response = await page.waitForResponse((r) => {
        const url = new URL(r.url());
        return (
          r.request().method() === 'GET' &&
          url.pathname === '/api/v1/posts' &&
          (url.searchParams.get('category') === 'NOTICE') === notices
        );
      });
      await response.finished();
      return response;
    }),
  );

/**
 * 상세가 다시 받은 응답을 그렸다 — 글 칸 머리의 댓글 수가 그 응답의 것이다. 상세는 받아 둔 것을 먼저 그리고 다시 받는데, 같은
 * 조회자의 재조회는 조회수를 올리지 않아(sp-docs/requirements/board.md §9.2) 받아 둔 것과 다시 받은 것이 같을 수 있다 — 같으면
 * 그려진 값으로 둘을 가르지 못한다. 그래서 부르는 쪽이 화면이 상세를 받아 둔 뒤 화면 밖에서 댓글을 달아(`commentOutside`) 다시
 * 받은 응답의 댓글 수만 다르게 해 둔다. `comments` 는 그 댓글을 단 뒤의 수다 — 응답이 그 수인지 먼저 본다.
 */
async function detailDrawn(page: Page, response: Response, comments: number) {
  const { data } = (await response.json()) as { data: { commentCount: number } };
  expect(data.commentCount, '다시 받은 응답이 화면 밖의 댓글을 셌다').toBe(comments);
  await expect(postPanel(page).getByText(new RegExp(`· 댓글 ${comments}$`))).toBeVisible();
}

/**
 * 화면 밖에서 그 글에 댓글을 단다 — 화면이 받아 둔 상세와 서버의 상세가 댓글 수로 갈린다(`detailDrawn`). board 의 주소와 Access
 * Token 은 화면이 보낸 요청(`sent`)의 것을 그대로 쓴다 — 흐름의 계정이 단 댓글이라 README 의 정리 절차가 지운다. 화면의 요청이
 * 아니므로 `Traffic` 에 섞이지 않는다.
 */
async function commentOutside(page: Page, sent: Request, postId: string) {
  const { authorization } = await sent.allHeaders();
  expect(authorization, '화면이 실은 Access Token').toMatch(/^Bearer /);
  const response = await page.request.post(`${new URL(sent.url()).origin}/api/v1/posts/${postId}/comments`, {
    headers: { authorization },
    data: { content: `화면 밖 댓글 ${unique()}` },
  });
  expect(response.status(), await response.text()).toBe(201);
}

/** 로그인 상태 — 머리글이 닉네임과 로그아웃을 보인다. */
async function expectLoggedIn(page: Page, nickname: string) {
  await expect(banner(page).getByText(nickname, { exact: true })).toBeVisible();
  await expect(banner(page).getByRole('button', { name: '로그아웃' })).toBeVisible();
}

/** 로그인 상태가 아니다 — 머리글이 로그인·가입 링크를 보이고 로그아웃이 없다. */
async function expectLoggedOut(page: Page) {
  await expect(banner(page).getByRole('link', { name: '로그인', exact: true })).toBeVisible();
  await expect(banner(page).getByRole('button', { name: '로그아웃' })).toHaveCount(0);
}

/** 목록이 다 그려졌다 — 글이 있으면 표, 없으면 빈 목록 문구다. */
const listShown = (page: Page) =>
  expect(main(page).getByRole('table').or(main(page).getByText('등록된 게시글이 없습니다', { exact: true }))).toBeVisible();

/** Mailpit 의 웹 API — 로컬의 SMTP 가 받은 메일을 읽는다(sp-docs/tech-stack.md §4.7.1 의 기본 주소). */
const MAILPIT = 'http://localhost:8025';
const CONFIRM = 'POST /api/v1/accounts/email-verification/confirm';

/** Mailpit 검색 결과의 메일 하나 — 쓰는 키만 둔다. */
interface MailSummary {
  ID: string;
  Subject: string;
  To: Array<{ Address: string }>;
  Created: string;
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * 그 이메일로 온 같은 목적의 메일 가운데 가장 최근 것의 링크. 본문을 읽기 전에 수신자와 제목을 모두 대조한다 — 재설정 흐름의
 * 계정에는 인증 메일도 있다. 메일은 커밋 뒤 따로 나가므로 `count` 통이 닿을 때까지 묻는다. 재발송하면 앞 메일의 링크는 죽는다
 * (sp-docs/requirements/member.md §11.1).
 *
 * Mailpit 은 화면이 아니라 이 테스트가 부른다(`page.request`) — 화면의 요청이 아니므로 `Traffic` 에 섞이지 않는다. 링크는 이 화면의
 * 오리진과 그 목적의 경로로 시작해야 한다(sp-docs/requirements/member.md §11.5).
 */
async function verificationLink(page: Page, email: string, count: number, path: 'verify-email' | 'reset-password' = 'verify-email') {
  const subject = path === 'verify-email' ? '이메일 인증' : '비밀번호 재설정';
  let found: MailSummary[] = [];
  await expect
    .poll(
      async () => {
        const response = await page.request.get(`${MAILPIT}/api/v1/search`, { params: { query: `to:"${email}"` } });
        if (!response.ok()) return `Mailpit 검색 ${response.status()}`;
        const { messages } = (await response.json()) as { messages: MailSummary[] };
        found = messages.filter((m) =>
          m.Subject === subject && m.To.some((to) => to.Address.toLowerCase() === email.toLowerCase()),
        );
        return found.length;
      },
      { message: `${email} 로 온 메일 — Mailpit 이 ${MAILPIT} 에 떠 있고 auth 의 메일 설정이 그것을 가리키는가`, timeout: 20_000 },
    )
    .toBe(count);
  const newest = found.reduce((a, b) => (Date.parse(b.Created) > Date.parse(a.Created) ? b : a));
  const message = await page.request.get(`${MAILPIT}/api/v1/message/${newest.ID}`);
  expect(message.ok(), 'Mailpit 의 메일 본문').toBe(true);
  const { Text } = (await message.json()) as { Text: string };
  const target = `${new URL(page.url()).origin}/${path}`;
  const shape = new RegExp(`^${escapeRegExp(target)}#token=[A-Za-z0-9_-]+$`);
  const link = Text.split(/\s+/).find((word) => shape.test(word));
  // 토큰은 그 계정의 자격이다 — 실패 메시지에 본문을 싣지 않는다.
  expect(link, `메일의 링크가 ${target}#token=… 꼴이다`).toBeDefined();
  return link as string;
}

/** 계정을 만든다 — 화면은 로그인하지 않고 메일을 확인하라고 한다(F-08). */
async function createAccount(page: Page, account: Account) {
  await page.goto('/signup');
  await main(page).getByLabel('이메일', { exact: true }).fill(account.email);
  await main(page).getByLabel('비밀번호', { exact: true }).fill(PASSWORD);
  await main(page).getByRole('button', { name: '계정 만들기', exact: true }).click();
  await expect(main(page).getByRole('heading', { name: '메일을 확인하세요', exact: true })).toBeVisible();
}

/**
 * 메일의 링크를 열어 인증한다. 화면은 주소창에서 토큰을 지우고, 확인을 누르기 전에는 확인 요청을 보내지 않는다
 * (sp-docs/security.md §12). 인증을 마치면 화면이 로그인으로 안내한다 — 확인은 토큰을 주지 않는다.
 */
async function verifyByMail(page: Page, email: string, count = 1) {
  const link = await verificationLink(page, email, count);
  const confirms: string[] = [];
  const onRequest = (request: Request) => {
    if (`${request.method()} ${new URL(request.url()).pathname}` === CONFIRM) confirms.push(request.url());
  };
  page.on('request', onRequest);
  try {
    await page.goto(link);
    const button = main(page).getByRole('button', { name: '이메일 인증하기', exact: true });
    await expect(button).toBeVisible();
    await expect.poll(() => new URL(page.url()).hash, '주소창의 fragment').toBe('');
    expect(confirms, '누르기 전의 확인 요청').toEqual([]);
    await button.click();
    await expect(main(page).getByText('이메일 인증을 마쳤습니다.', { exact: true })).toBeVisible();
    expect(confirms).toHaveLength(1);
  } finally {
    page.off('request', onRequest);
  }
}

/** 인증한 뒤 처음 로그인한다 — 인증 화면의 로그인 안내에서. 프로필이 없으므로 화면이 프로필 등록으로 보낸다. */
async function firstLogin(page: Page, account: Account) {
  await main(page).getByRole('link', { name: '로그인하기', exact: true }).click();
  await at(page, '/login', heading(page, '로그인'));
  await main(page).getByLabel('이메일', { exact: true }).fill(account.email);
  await main(page).getByLabel('비밀번호', { exact: true }).fill(PASSWORD);
  await main(page).getByRole('button', { name: '로그인', exact: true }).click();
  await at(page, '/signup/profile', heading(page, '프로필 등록'));
}

/** 프로필을 등록한다. 목록이 다 그려지고 목록 화면의 조회가 끝나면 끝난다 — 뒤따르는 흐름이 새로고침할 수 있다. */
async function registerProfile(page: Page, account: Account) {
  await main(page).getByLabel('닉네임', { exact: true }).fill(account.nickname);
  const listed = nextLists(page);
  await main(page).getByRole('button', { name: '프로필 등록', exact: true }).click();
  await at(page, '/posts', heading(page, '게시판'));
  await expectLoggedIn(page, account.nickname);
  await listed;
  await listShown(page);
}

/**
 * 가입 — 계정을 만들고, 그 이메일로 온 메일의 링크로 인증하고, 로그인해 프로필을 등록한다(sp-docs/requirements/member.md §4).
 * 목록이 다 그려지면 끝난다.
 */
async function signUp(page: Page, account: Account = newAccount()): Promise<Account> {
  await createAccount(page, account);
  await verifyByMail(page, account.email);
  await firstLogin(page, account);
  await registerProfile(page, account);
  return account;
}

/**
 * 보호된 경로가 로그인으로 보낸다 — 머리글의 「마이페이지」를 누를 때와 주소로 「새 글」을 열 때. 목록에서 시작한다 — 로그인
 * 화면에서 누르면 처음부터 로그인 화면이라 옮겨 간 것을 볼 수 없다.
 */
async function openProtected(page: Page) {
  // 목록은 받아 둔 것을 먼저 그리고 다시 받는다 — 다시 받는 응답이 끝나기 전에 떠나면 그 요청이 끊겨 실패한 요청으로 남는다.
  const relisted = nextLists(page);
  await banner(page).getByRole('link', { name: '게시판', exact: true }).click();
  await at(page, '/posts', heading(page, '게시판'));
  await relisted;
  await listShown(page);
  await banner(page).getByRole('link', { name: '마이페이지', exact: true }).click();
  await at(page, '/login', heading(page, '로그인'));
  await page.goto('/posts/new');
  await at(page, '/login', heading(page, '로그인'));
  await expect(main(page).getByRole('heading', { name: '로그인', exact: true })).toBeVisible();
}

async function logIn(page: Page, account: Account) {
  await banner(page).getByRole('link', { name: '로그인', exact: true }).click();
  await at(page, '/login', heading(page, '로그인'));
  await submitLogin(page, account, PASSWORD);
}

async function submitLogin(page: Page, account: Account, password: string) {
  await main(page).getByLabel('이메일', { exact: true }).fill(account.email);
  await main(page).getByLabel('비밀번호', { exact: true }).fill(password);
  await main(page).getByRole('button', { name: '로그인', exact: true }).click();
  await at(page, '/posts', heading(page, '게시판'));
  await expectLoggedIn(page, account.nickname);
}

/** 탈퇴 — 마이페이지의 탈퇴 칸에서 비밀번호를 한 번 내는 한 동작이다. 로그인 화면이 끝났다고 알리면 끝난다. */
async function withdraw(page: Page, password = PASSWORD) {
  await banner(page).getByRole('link', { name: '마이페이지', exact: true }).click();
  await at(page, '/me', heading(page, '마이페이지'));
  const section = panel(page, '탈퇴');
  await section.getByLabel('현재 비밀번호', { exact: true }).fill(password);
  await section.getByRole('button', { name: '탈퇴', exact: true }).click();
  await at(page, '/login', heading(page, '로그인'));
  await expect(main(page).getByText('탈퇴했습니다.', { exact: true })).toBeVisible();
}

/** 글을 쓴다 — 목록의 「새 글」에서. 상세에 도착하면 그 글의 id 를 돌려준다. */
async function writePost(page: Page, title: string, content: string, category?: 'FREE' | 'QNA'): Promise<string> {
  await banner(page).getByRole('link', { name: '게시판', exact: true }).click();
  await at(page, '/posts', heading(page, '게시판'));
  await main(page).getByRole('button', { name: '새 글', exact: true }).click();
  await at(page, '/posts/new', heading(page, '새 글'));
  if (category) await main(page).getByLabel('카테고리', { exact: true }).selectOption(category);
  await main(page).getByLabel('제목', { exact: true }).fill(title);
  await main(page).getByLabel('본문', { exact: true }).fill(content);
  await main(page).getByRole('button', { name: '등록', exact: true }).click();
  await at(page, /^\/posts\/\d+$/, postPanel(page));
  await expect(main(page).getByRole('heading', { name: title, exact: true })).toBeVisible();
  return new URL(page.url()).pathname.split('/')[2];
}

/** 내 글에서 그 글을 열어 지운다 — 흐름이 쓴 글을 치운다. 목록에 도착하면 끝난다. */
async function removeMyPost(page: Page, title: string) {
  await banner(page).getByRole('link', { name: '내 글', exact: true }).click();
  await at(page, '/posts/mine', heading(page, '내 글'));
  await main(page).getByRole('link', { name: title, exact: true }).click();
  await at(page, /^\/posts\/\d+$/, postPanel(page));
  await postPanel(page).getByRole('button', { name: '삭제', exact: true }).click();
  await at(page, '/posts', heading(page, '게시판'));
}

test('가입 — 메일의 링크로 인증하고 로그인해 프로필까지 만들어지고 로그인 상태다', async ({ page, traffic }) => {
  const account = await signUp(page);

  // 계정 → 인증 → 로그인 → 프로필 순서다(sp-docs/api-contract.md §9.1·§9.10). 계정을 만든 화면은 로그인하지 않았다.
  expect(traffic.answered.filter((a) => a.key.startsWith('POST '))).toEqual([
    { key: 'POST /api/v1/accounts', status: 201 },
    { key: CONFIRM, status: 204 },
    { key: 'POST /api/v1/auth/login', status: 200 },
    { key: 'POST /api/v1/members', status: 201 },
  ]);
  // 마이페이지가 두 서비스에서 그 계정과 프로필을 읽는다 — 이메일은 auth, 닉네임은 member 다.
  await banner(page).getByRole('link', { name: '마이페이지', exact: true }).click();
  await at(page, '/me', heading(page, '마이페이지'));
  await expect(panel(page, '계정').getByText(account.email, { exact: true })).toBeVisible();
  await expect(panel(page, '프로필').getByText(account.nickname, { exact: true })).toBeVisible();

  await withdraw(page);
});

test('인증 전 로그인 — 인증 메일을 다시 받는 길을 안내한다. 다시 받은 메일의 링크로 인증하면 로그인된다', async ({ page, traffic }) => {
  const account = newAccount();
  await createAccount(page, account);

  // 인증하기 전에 로그인한다 — 비밀번호가 맞아도 403 AU006 이다(sp-docs/api-contract.md §2.1).
  await banner(page).getByRole('link', { name: '로그인', exact: true }).click();
  await at(page, '/login', heading(page, '로그인'));
  await main(page).getByLabel('이메일', { exact: true }).fill(account.email);
  await main(page).getByLabel('비밀번호', { exact: true }).fill(PASSWORD);
  await main(page).getByRole('button', { name: '로그인', exact: true }).click();
  await expect(page.locator('[data-error-code="AU006"]')).toBeVisible();
  await expect(main(page).getByText('이메일 인증을 마쳐야 로그인할 수 있습니다.', { exact: true })).toBeVisible();
  await expectLoggedOut(page);
  expect(traffic.answered.filter((a) => a.key === 'POST /api/v1/auth/login')).toEqual([
    { key: 'POST /api/v1/auth/login', status: 403 },
  ]);

  // 안내를 따라 인증 메일을 다시 받는다 — 앞 메일의 링크는 죽고 새 메일의 링크만 산다(sp-docs/requirements/member.md §11.1).
  await main(page).getByRole('link', { name: '인증 메일 다시 받기', exact: true }).click();
  await at(page, '/verify-email/resend', heading(page, '인증 메일 다시 받기'));
  await main(page).getByLabel('이메일', { exact: true }).fill(account.email);
  await main(page).getByRole('button', { name: '인증 메일 보내기', exact: true }).click();
  await expect(main(page).getByText('요청을 받았습니다.', { exact: false })).toBeVisible();
  expect(traffic.answered.filter((a) => a.key === 'POST /api/v1/accounts/email-verification')).toEqual([
    { key: 'POST /api/v1/accounts/email-verification', status: 202 },
  ]);

  await verifyByMail(page, account.email, 2);
  await firstLogin(page, account);
  await registerProfile(page, account);
  await withdraw(page);
});

test('새로고침 — 로그인 상태가 이어진다', async ({ page, traffic }) => {
  const account = await signUp(page);

  await page.reload();
  await expectLoggedIn(page, account.nickname);
  // Access Token 은 메모리에만 있으므로 이어 준 것은 Refresh Token 의 재발급이다(CLAUDE.md 「경계」).
  expect(traffic.answered.filter((a) => a.key === 'POST /api/v1/auth/reissue')).toEqual([
    { key: 'POST /api/v1/auth/reissue', status: 200 },
  ]);
  // 보호된 화면도 그대로 열린다.
  await banner(page).getByRole('link', { name: '마이페이지', exact: true }).click();
  await at(page, '/me', heading(page, '마이페이지'));
  await expect(panel(page, '계정').getByText(account.email, { exact: true })).toBeVisible();

  await withdraw(page);
});

test('글 작성 → 상세 → 수정 → 삭제 — 각 단계가 반영되고 삭제 뒤 상세가 없다', async ({ page, traffic }) => {
  const account = await signUp(page);
  const title = `e2e 글 ${unique()}`;
  const content = `본문 ${unique()}`;

  const id = await writePost(page, title, content);
  const detail = `/posts/${id}`;
  await expect(main(page).getByText(content, { exact: true })).toBeVisible();

  // 목록에서 그 글을 찾아 연다. 상세가 다시 받은 것을 그릴 때까지 기다린다 — 화면이 상세를 받아 둔 뒤 화면 밖에서 댓글을 달아
  // 다시 받은 것만 댓글이 1 이다.
  const listed = nextListSent(page);
  await banner(page).getByRole('link', { name: '게시판', exact: true }).click();
  await at(page, '/posts', heading(page, '게시판'));
  await commentOutside(page, await listed, id);
  const reread = nextGet(page, `/api/v1${detail}`);
  await main(page).getByRole('link', { name: title, exact: true }).click();
  await at(page, detail, postPanel(page));
  await detailDrawn(page, await reread, 1);
  await expect(postPanel(page).getByRole('link', { name: account.nickname, exact: true })).toBeVisible();
  await expect(main(page).getByText(content, { exact: true })).toBeVisible();

  // 수정. 수정 화면은 고칠 글을 스스로 받아 그 값으로 입력칸을 한 번 채운다 — 채운 뒤에 온 응답이 입력을 덮으면 옛 값이
  // 저장된다. 그래서 채워진 것을 보고 입력한 다음, 수정 화면이 받은 응답을 기다려 입력이 그대로인지 본다. 상세가 다시 받은 것을
  // 그린 뒤에 기다리기 시작하므로 그 응답은 수정 화면의 것이다.
  const edited = { title: `${title} 고침`, content: `${content} 고침` };
  const titleBox = main(page).getByLabel('제목', { exact: true });
  const contentBox = main(page).getByLabel('본문', { exact: true });
  const loaded = nextGet(page, `/api/v1${detail}`);
  await postPanel(page).getByRole('button', { name: '수정', exact: true }).click();
  await at(page, `${detail}/edit`, heading(page, '글 수정'));
  await expect(titleBox).toHaveValue(title);
  await expect(contentBox).toHaveValue(content);
  await titleBox.fill(edited.title);
  await contentBox.fill(edited.content);
  await (await loaded).finished();
  await expect(titleBox).toHaveValue(edited.title);
  await expect(contentBox).toHaveValue(edited.content);
  await main(page).getByRole('button', { name: '저장', exact: true }).click();
  await at(page, detail, postPanel(page));
  await expect(main(page).getByRole('heading', { name: edited.title, exact: true })).toBeVisible();
  await expect(main(page).getByText(edited.content, { exact: true })).toBeVisible();

  // 삭제. 목록은 받아 둔 것을 먼저 그리고 다시 받는다 — 받아 둔 목록에는 원래 제목이 있다. 그것이 사라지면 다시 받은 목록이고,
  // 거기에 고친 제목도 없어야 한다. 주소로 열면 없는 글이다 — 목록 화면의 조회가 끝난 뒤에 연다.
  const relisted = nextLists(page);
  await postPanel(page).getByRole('button', { name: '삭제', exact: true }).click();
  await at(page, '/posts', heading(page, '게시판'));
  await relisted;
  await listShown(page);
  await expect(main(page).getByRole('link', { name: title, exact: true })).toHaveCount(0);
  await expect(main(page).getByRole('link', { name: edited.title, exact: true })).toHaveCount(0);
  await page.goto(detail);
  await expect(page.locator('[data-error-code="P001"]')).toBeVisible();
  await expect(main(page).getByRole('heading', { name: edited.title, exact: true })).toHaveCount(0);

  expectPreflights(traffic, page, id);
  await withdraw(page);
});

test('댓글 작성 → 수정 → 삭제 — 각 단계가 반영된다', async ({ page }) => {
  const account = await signUp(page);
  const title = `e2e 댓글을 받는 글 ${unique()}`;
  await writePost(page, title, `본문 ${unique()}`);
  const comments = panel(page, '댓글 0');
  await expect(comments.getByText('댓글이 없습니다', { exact: true })).toBeVisible();

  const written = `댓글 ${unique()}`;
  await main(page).getByPlaceholder(/^댓글/).fill(written);
  await main(page).getByRole('button', { name: '등록', exact: true }).click();
  const item = main(page).getByRole('listitem').filter({ hasText: account.nickname });
  await expect(item.getByText(written, { exact: true })).toBeVisible();
  await expect(panel(page, '댓글 1')).toBeVisible();

  const edited = `${written} 고침`;
  await item.getByRole('button', { name: '수정', exact: true }).click();
  await expect(item.getByLabel('댓글 수정')).toHaveValue(written);
  await item.getByLabel('댓글 수정').fill(edited);
  await item.getByRole('button', { name: '저장', exact: true }).click();
  await expect(item.getByText(edited, { exact: true })).toBeVisible();
  await expect(item.getByText(written, { exact: true })).toHaveCount(0);

  await item.getByRole('button', { name: '삭제', exact: true }).click();
  await expect(panel(page, '댓글 0').getByText('댓글이 없습니다', { exact: true })).toBeVisible();
  await expect(main(page).getByText(edited, { exact: true })).toHaveCount(0);

  await removeMyPost(page, title);
  await withdraw(page);
});

test('내 글 — 방금 쓴 글이 보인다', async ({ page }) => {
  await signUp(page);
  const title = `e2e 내 글 ${unique()}`;
  await writePost(page, title, `본문 ${unique()}`);

  await banner(page).getByRole('link', { name: '내 글', exact: true }).click();
  await at(page, '/posts/mine', heading(page, '내 글'));
  await expect(main(page).getByRole('link', { name: title, exact: true })).toBeVisible();

  await removeMyPost(page, title);
  await withdraw(page);
});

test('닉네임 수정 — 과거 글의 작성자 이름이 그대로다(스냅샷)', async ({ page }) => {
  const account = await signUp(page);
  const title = `e2e 스냅샷 ${unique()}`;
  const id = await writePost(page, title, `본문 ${unique()}`);

  const renamed = newNickname();
  await banner(page).getByRole('link', { name: '마이페이지', exact: true }).click();
  await at(page, '/me', heading(page, '마이페이지'));
  const profile = panel(page, '프로필');
  await profile.getByLabel('새 닉네임', { exact: true }).fill(renamed);
  await profile.getByRole('button', { name: '수정', exact: true }).click();
  await expect(main(page).getByText('닉네임 수정 완료', { exact: true })).toBeVisible();
  await expect(profile.getByText(renamed, { exact: true })).toBeVisible();
  await expectLoggedIn(page, renamed);

  // 글은 작성 당시의 닉네임을 갖는다(sp-docs/adr/0003) — 목록과 상세 둘 다, 개명 뒤에 서버에서 다시 받은 것으로 본다. 받아 둔
  // 목록은 글을 쓰기 전에 받은 것이라 그 행이 없다. 상세는 개명 전에 받아 둔 것을 먼저 그리므로 다시 받은 응답이 그려지기를
  // 기다린다.
  const listed = nextListSent(page);
  await banner(page).getByRole('link', { name: '게시판', exact: true }).click();
  await at(page, '/posts', heading(page, '게시판'));
  const row = main(page).getByRole('row').filter({ hasText: title });
  await expect(row.getByRole('link', { name: account.nickname, exact: true })).toBeVisible();
  // 화면 밖의 댓글은 개명 뒤에 단다 — 댓글 칸에는 새 닉네임이 보이므로 작성자 이름은 글 칸에서만 본다.
  await commentOutside(page, await listed, id);
  const reread = nextGet(page, `/api/v1/posts/${id}`);
  await row.getByRole('link', { name: title, exact: true }).click();
  await at(page, `/posts/${id}`, postPanel(page));
  await detailDrawn(page, await reread, 1);
  await expect(postPanel(page).getByRole('link', { name: account.nickname, exact: true })).toBeVisible();
  await expect(postPanel(page).getByText(renamed)).toHaveCount(0);

  await removeMyPost(page, title);
  await withdraw(page);
});

test('탈퇴 — 한 동작으로 끝나고 로그인 상태가 아니다', async ({ page, traffic }) => {
  await signUp(page);

  await withdraw(page);
  // 한 번 누른 탈퇴가 계정 → 프로필 순서로 둘 다 끝냈다(sp-docs/api-contract.md §9.1.1).
  expect(traffic.answered.filter((a) => a.key.startsWith('DELETE '))).toEqual([
    { key: 'DELETE /api/v1/accounts/me', status: 204 },
    { key: 'DELETE /api/v1/members/me', status: 204 },
  ]);
  await expectLoggedOut(page);
  await openProtected(page);
});

test('로그아웃 뒤 보호된 경로 — 로그인으로 간다', async ({ page }) => {
  const account = await signUp(page);

  await banner(page).getByRole('button', { name: '로그아웃' }).click();
  await at(page, '/login', heading(page, '로그인'));
  await expectLoggedOut(page);
  await openProtected(page);

  // 치운다 — 다시 로그인해 탈퇴한다.
  await logIn(page, account);
  await withdraw(page);
});

test('글 상세에서 로그아웃 — 떠나는 화면이 다시 묻지 않아 저장된 조회수가 오르지 않는다', async ({ page, traffic }) => {
  const account = await signUp(page);
  const title = `e2e 조회수 ${unique()}`;
  await writePost(page, title, `본문 ${unique()}`);
  // 상세가 글과 댓글을 다 그렸다. 글 칸의 조회수가 지금 저장된 값이다 — 이 조회가 올린 뒤의 값이다. 떠나는 화면이 다시 물으면
  // 그 조회는 토큰 없이 나가 이 계정과 다른 조회자이므로 조회수가 오른다(sp-docs/requirements/board.md §9.2) — 같은 계정의
  // 재조회는 24시간 안이면 오르지 않는다.
  await expect(panel(page, '댓글 0').getByText('댓글이 없습니다', { exact: true })).toBeVisible();
  const line = await postPanel(page).getByText(/조회 \d+ /).innerText();
  const views = /조회 (\d+) /.exec(line)?.[1];
  expect(views).toBeDefined();
  const answered = traffic.answered.length;

  await banner(page).getByRole('button', { name: '로그아웃' }).click();
  await at(page, '/login', heading(page, '로그인'));
  await expectLoggedOut(page);
  // 다시 물었으면 그 응답이 여기 남는다.
  await page.waitForTimeout(500);
  expect(traffic.answered.slice(answered)).toEqual([{ key: 'POST /api/v1/auth/logout', status: 204 }]);

  // 목록은 조회수를 올리지 않고 서버의 값을 보인다 — 세션이 바뀌어 받아 둔 것이 없다.
  await banner(page).getByRole('link', { name: '게시판', exact: true }).click();
  await at(page, '/posts', heading(page, '게시판'));
  const row = main(page).getByRole('row').filter({ hasText: title });
  await expect(row.getByRole('cell').nth(3)).toHaveText(views as string);

  await logIn(page, account);
  await removeMyPost(page, title);
  await withdraw(page);
});

test('F-16 비밀번호 찾기 — 재설정 메일을 열어 비밀번호를 바꾸고 새 비밀번호로 로그인한다', async ({ page, traffic }) => {
  const account = await signUp(page);
  const password = 'Changed1!';
  const reset = '/api/v1/accounts/password-reset';
  await banner(page).getByRole('button', { name: '로그아웃' }).click();
  await at(page, '/login', heading(page, '로그인'));
  await expectLoggedOut(page);
  await main(page).getByRole('link', { name: '비밀번호 찾기', exact: true }).click();
  await at(page, '/reset-password/request', heading(page, '비밀번호 찾기'));
  await main(page).getByLabel('이메일', { exact: true }).fill(account.email);
  const requested = nextResponse(page, 'POST', reset);
  await main(page).getByRole('button', { name: '재설정 메일 보내기' }).click();
  await expect(main(page).getByText('요청을 받았습니다.')).toBeVisible();
  expect((await requested).status()).toBe(202);

  await page.goto(await verificationLink(page, account.email, 1, 'reset-password'));
  await at(page, '/reset-password', heading(page, '비밀번호 재설정'));
  await expect.poll(() => new URL(page.url()).hash === '', '주소창에서 토큰을 지웠다').toBe(true);
  await main(page).getByLabel('새 비밀번호', { exact: true }).fill(password);
  const confirms = () => traffic.answered.filter((a) => a.key === `POST ${reset}/confirm`);
  expect(confirms()).toEqual([]);
  await main(page).getByRole('button', { name: '비밀번호 바꾸기' }).click();
  await expect(main(page).getByText('비밀번호를 바꿨습니다.')).toBeVisible();
  expect(confirms()).toEqual([{ key: `POST ${reset}/confirm`, status: 204 }]);
  await expectLoggedOut(page);

  await main(page).getByRole('link', { name: '로그인하기', exact: true }).click();
  await at(page, '/login', heading(page, '로그인'));
  const loggedIn = nextResponse(page, 'POST', '/api/v1/auth/login');
  await submitLogin(page, account, password);
  const login = await loggedIn;
  expect(login.status()).toBe(200);
  expect(login.request().postDataJSON().password === password, '새 비밀번호로 로그인했다').toBe(true);
  await withdraw(page, password);
});

async function boardData(pending: Promise<Response>, status = 200) {
  const response = await pending;
  expect(response.status()).toBe(status);
  return (await response.json()).data;
}

test('F-16 카테고리 — 질문으로 쓴 글은 자유 탭에서 사라지고 질문 탭에 보인다', async ({ page }) => {
  await signUp(page);
  const title = `e2e 질문 ${unique()}`;
  const id = await writePost(page, title, '질문 본문', 'QNA');
  const other = `e2e 자유 ${unique()}`;
  const otherId = await writePost(page, other, '자유 본문', 'FREE');
  const listed = nextLists(page);
  await banner(page).getByRole('link', { name: '게시판', exact: true }).click();
  await at(page, '/posts', heading(page, '게시판'));
  await listed;
  const link = (name: string) => main(page).getByRole('link', { name, exact: true });
  await expect(link(title)).toBeVisible();
  await expect(link(other)).toBeVisible();
  expect.soft(await link(title).evaluate(isDisplayed), '전체 탭에 질문 글이 보인다').toBe(true);
  expect.soft(await link(other).evaluate(isDisplayed), '전체 탭에 자유 글이 보인다').toBe(true);

  // 처음 여는 탭마다 두 글 중 하나만 보여야 한다. 전체 목록이나 앞 탭의 목록으로는 통과하지 않는다.
  for (const [label, category, visibleId, visible, hidden] of [
    ['자유', 'FREE', otherId, other, title],
    ['질문', 'QNA', id, title, other],
  ] as const) {
    const tab = main(page).getByRole('group', { name: '카테고리' }).getByRole('button', { name: label, exact: true });
    expect.soft(await tab.evaluate(isDisplayed), `${label} 탭이 보인다`).toBe(true);
    const listing = page.waitForResponse((r) => {
      const url = new URL(r.url());
      return r.request().method() === 'GET' && url.pathname === '/api/v1/posts' && url.searchParams.get('category') === category;
    });
    await tab.click();
    await expect(tab).toHaveAttribute('aria-pressed', 'true');
    const { content } = await boardData(listing);
    expect(content).toContainEqual(expect.objectContaining({ id: Number(visibleId), category, title: visible }));
    expect(content).not.toContainEqual(expect.objectContaining({ title: hidden }));
    await expect(link(visible)).toBeVisible();
    await expect(link(visible)).toHaveAttribute('href', `/posts/${visibleId}`);
    await expect(link(hidden)).toHaveCount(0);
    expect.soft(await tab.evaluate(isDisplayed), `선택한 ${label} 탭이 보인다`).toBe(true);
    expect.soft(await link(visible).evaluate(isDisplayed), `${label} 탭에 해당 글이 보인다`).toBe(true);
  }
  await removeMyPost(page, other);
  await removeMyPost(page, title);
  await withdraw(page);
});

/** 같은 주소에서도 메서드별로 board 가 허용한 OPTIONS 를 실제로 보았는지 검사한다. */
function expectBoardPreflight(traffic: Traffic, page: Page, response: Response) {
  const origin = new URL(page.url()).origin;
  const method = response.request().method();
  const { pathname } = new URL(response.url());
  const seen = traffic.preflightsTo(pathname).filter((p) => p.method === method && p.url === response.url());
  expect(seen.length, `${method} ${pathname} 의 preflight`).toBeGreaterThan(0);
  for (const p of seen) {
    expect(allowed(p, origin)).toBe(true);
    expect(p.allowCredentials).toBeNull();
  }
}

/** 문서를 새로 받아 메모리의 상세 캐시를 비운다. 이때 그려진 글 칸은 다시 받은 응답의 것이다. */
async function reloadPost(page: Page, id: string) {
  const detail = nextGet(page, `/api/v1/posts/${id}`);
  await page.reload();
  await at(page, `/posts/${id}`, postPanel(page));
  await expect(panel(page, '댓글 0').getByText('댓글이 없습니다', { exact: true })).toBeVisible();
  return boardData(detail);
}

test('F-16 좋아요 — 누르고 취소한 상태와 수가 쓰기 응답과 새로 받은 상세에 맞는다', async ({ page, traffic }) => {
  await signUp(page);
  const title = `e2e 좋아요 ${unique()}`;
  const id = await writePost(page, title, '좋아요 본문');
  await expect(panel(page, '댓글 0').getByText('댓글이 없습니다', { exact: true })).toBeVisible();
  const like = postPanel(page).getByRole('button', { name: /^좋아요 \d+$/ });
  const shown = async (liked: boolean, count: number) => {
    await expect(like).toHaveAttribute('aria-pressed', String(liked));
    await expect(like).toHaveText(`좋아요 ${count}`);
    expect.soft(await like.evaluate(isDisplayed), `좋아요 ${count} 버튼이 보인다`).toBe(true);
  };
  await shown(false, 0);
  // PUT 에 허용된 메서드가 같은 주소의 DELETE 까지 포함할 수 있다. 취소도 직접 묻도록 브라우저 캐시를 끈다.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  for (const [method, liked, likeCount] of [['PUT', true, 1], ['DELETE', false, 0]] as const) {
    const updated = nextResponse(page, method, `/api/v1/posts/${id}/like`);
    await like.click();
    const response = await updated;
    expect(response.status()).toBe(200);
    expect((await response.json()).data).toEqual({ liked, likeCount });
    await shown(liked, likeCount);
    expectBoardPreflight(traffic, page, response);
    expect(await reloadPost(page, id)).toMatchObject({ id: Number(id), liked, likeCount });
    await shown(liked, likeCount);
  }
  await removeMyPost(page, title);
  await withdraw(page);
});

/** toBeVisible 은 요소나 조상이 완전히 투명해도 통과하므로 브라우저에서 따로 확인한다. */
function isDisplayed(element: Element) {
  return element.checkVisibility({ opacityProperty: true, visibilityProperty: true });
}

test('F-16 답글 — 부모를 지워도 삭제된 댓글 자리 아래에 답글이 남는다', async ({ page }) => {
  await signUp(page);
  const title = `e2e 답글 ${unique()}`;
  const id = await writePost(page, title, '답글 본문');
  const parent = `부모 댓글 ${unique()}`;
  const reply = `남을 답글 ${unique()}`;
  const path = `/api/v1/posts/${id}/comments`;
  await expect(panel(page, '댓글 0').getByText('댓글이 없습니다', { exact: true })).toBeVisible();
  await main(page).getByPlaceholder(/^댓글/).fill(parent);
  const created = nextResponse(page, 'POST', path);
  await main(page).getByRole('button', { name: '등록', exact: true }).click();
  const { id: parentId } = await boardData(created, 201);
  const item = main(page).getByRole('listitem').filter({ hasText: parent });
  await expect(panel(page, '댓글 1').getByText(parent, { exact: true })).toBeVisible();
  await item.getByRole('button', { name: '답글 쓰기' }).click();
  await item.getByLabel('답글', { exact: true }).fill(reply);
  await item.getByRole('button', { name: '답글 등록' }).click();
  await expect(panel(page, '댓글 2')).toBeVisible();
  await expect(item.getByRole('list', { name: '답글' }).getByText(reply, { exact: true })).toBeVisible();

  // 이 항목 안의 두 번째 삭제는 답글의 것이다. 부모 id 로 간 DELETE 와 그 뒤의 목록을 함께 확인한다.
  const removed = nextResponse(page, 'DELETE', `/api/v1/comments/${parentId}`);
  const refreshed = nextGet(page, path);
  await item.getByRole('button', { name: '삭제', exact: true }).first().click();
  expect((await removed).status()).toBe(204);
  expect((await boardData(refreshed)).content).toMatchObject([
    { id: parentId, deleted: true, content: null, replies: [{ parentId, content: reply, deleted: false }] },
  ]);
  const comments = panel(page, '댓글 1');
  const deleted = comments.getByRole('listitem').filter({ has: page.getByText('삭제된 댓글입니다', { exact: true }) });
  const replies = deleted.getByRole('list', { name: '답글' });
  const notice = deleted.getByText('삭제된 댓글입니다', { exact: true });
  const body = replies.getByText(reply, { exact: true });
  await expect(notice).toBeVisible();
  await expect(body).toBeVisible();
  await expect(comments.getByText(parent, { exact: true })).toHaveCount(0);

  // 표시나 배치가 잘못돼도 답글과 글을 지우고 탈퇴까지 진행한다.
  expect.soft(await notice.evaluate(isDisplayed), '삭제 안내가 보인다').toBe(true);
  expect.soft(await body.evaluate(isDisplayed), '답글 본문이 보인다').toBe(true);
  const noticeBottom = await notice.evaluate((el) => el.getBoundingClientRect().bottom);
  const replyTop = await body.evaluate((el) => el.getBoundingClientRect().top);
  expect.soft(replyTop, '답글 본문이 삭제 안내 아래에 있다').toBeGreaterThanOrEqual(noticeBottom);

  await replies.getByRole('button', { name: '삭제', exact: true }).click();
  await expect(panel(page, '댓글 0').getByText('댓글이 없습니다', { exact: true })).toBeVisible();
  await removeMyPost(page, title);
  await withdraw(page);
});

test('F-16 첨부 — 올린 PNG 를 board 에서 직접 받아 갤러리에 그리고 지운다', async ({ page, traffic }) => {
  await signUp(page);
  const title = `e2e 이미지 ${unique()}`;
  const id = await writePost(page, title, '첨부 본문');
  const path = `/api/v1/posts/${id}`;
  const filename = 'pixel.png';
  const file = fileURLToPath(new URL(filename, import.meta.url));
  const picker = main(page).getByLabel('이미지 첨부', { exact: true });
  await picker.setInputFiles(file);
  const uploaded = nextResponse(page, 'POST', `${path}/attachments`);
  const detail = nextGet(page, path);
  const image = page.waitForResponse((r) =>
    r.request().resourceType() === 'image' && new URL(r.url()).pathname.startsWith('/api/v1/attachments/'),
  );
  await main(page).getByRole('button', { name: '이미지 올리기' }).click();
  const upload = await uploaded;
  expect(upload.status()).toBe(201);
  expectBoardPreflight(traffic, page, upload);
  const { data: attachment } = await upload.json();
  expect(attachment).toMatchObject({ originalFilename: filename, contentType: 'image/png' });
  expect((await boardData(detail)).attachments).toEqual([attachment]);

  // 같은 board 의 다운로드 응답과 그 바이트를 실제로 해독한 img 둘 다 본다.
  const board = new URL(upload.url()).origin;
  expect(board).not.toBe(new URL(page.url()).origin);
  const downloadPath = `/api/v1/attachments/${attachment.id}`;
  const url = board + downloadPath;
  const gallery = main(page).getByRole('list', { name: '첨부 이미지' });
  const gone = async () => {
    await expect(gallery).toHaveCount(0);
    await expect(main(page).getByRole('img', { name: filename, exact: true })).toHaveCount(0);
  };
  try {
    const downloaded = await image;
    expect(downloaded.url()).toBe(url);
    expect(downloaded.status()).toBe(200);
    expect(downloaded.headers()['content-type']).toBe('image/png');
    expect(await downloaded.body()).toEqual(readFileSync(file));
    const img = gallery.getByRole('img', { name: filename, exact: true });
    await expect(img).toBeVisible();
    await expect(img).toHaveAttribute('src', url);
    await expect(img).toHaveJSProperty('currentSrc', url);
    await expect(img).toHaveJSProperty('naturalWidth', 1);
    expect(await img.evaluate(isDisplayed), '갤러리 이미지가 보인다').toBe(true);
  } finally {
    // 이미지 표시에 문제가 있어도 업로드에 성공한 첨부는 화면에서 지운다.
    const removed = nextResponse(page, 'DELETE', downloadPath);
    const refreshed = nextGet(page, path);
    await gallery.getByRole('button', { name: `${filename} 첨부 삭제` }).click();
    const removal = await removed;
    expect(removal.status()).toBe(204);
    expectBoardPreflight(traffic, page, removal);
    expect((await boardData(refreshed)).attachments).toEqual([]);
    await expect(picker).toBeEnabled();
    await gone();
    // 삭제 직후에는 화면이 캐시에서도 먼저 뺀다. 새 문서에서 작성자의 상세가 그려진 뒤에도 없어야 한다.
    expect((await reloadPost(page, id)).attachments).toEqual([]);
    await expect(picker).toBeVisible();
    await gone();
    await removeMyPost(page, title);
    await withdraw(page);
  }
});

/**
 * preflight 가 실제로 오갔다 — 브라우저가 세 서비스에 OPTIONS 를 보냈고 **그 서비스가** 이 화면의 오리진과 원요청의 메서드를
 * 허용한다고 답했다. 본 주소는 흐름이 처음 부른 주소들이라 브라우저에 그 주소의 preflight 결과가 없었다 — 계정 생성은 JSON
 * 본문이, 프로필 등록은 토큰과 JSON 본문이, 글 상세는 토큰이 preflight 를 부른다.
 *
 * - 서비스의 답에는 `Access-Control-Allow-Credentials` 가 없다(sp-docs/security.md §1.1 의 `allowCredentials = false`).
 *   가로채기를 켜면 Playwright 가 대신 답하는데 그 답은 `true` 를 싣는다 — 이 검사가 그 답을 서비스의 답으로 읽지 않는다
 * - 프록시 모드는 같은 오리진이라 preflight 가 없다 — 여기서 빈 자리가 된다
 * - 글 수정은 `PUT` 이다 — board 만 쓰고 sp-docs/security.md §1.1 이 허용 메서드에서 빠졌던 것으로 적은 메서드다. 수정은 JSON
 *   본문의 `Content-Type` 을 실어 보내고, 그 주소에 앞서 받아 둔 조회의 preflight 결과는 그 헤더를 허용하지 않았으므로 브라우저가
 *   `PUT` 을 따로 묻는다(F-06 측정). 그 preflight 를 board 가 허용했는지와 수정이 성공했는지를 본다
 */
function expectPreflights(traffic: Traffic, page: Page, postId: string) {
  const origin = new URL(page.url()).origin;
  const firstAnswer = (path: string) => {
    const [first] = traffic.preflightsTo(path);
    return first && { path, method: first.method, allowed: allowed(first, origin), allowCredentials: first.allowCredentials };
  };
  expect(['/api/v1/accounts', '/api/v1/members', `/api/v1/posts/${postId}`].map(firstAnswer)).toEqual([
    { path: '/api/v1/accounts', method: 'POST', allowed: true, allowCredentials: null },
    { path: '/api/v1/members', method: 'POST', allowed: true, allowCredentials: null },
    { path: `/api/v1/posts/${postId}`, method: 'GET', allowed: true, allowCredentials: null },
  ]);
  const puts = traffic.preflightsTo(`/api/v1/posts/${postId}`).filter((p) => p.method === 'PUT');
  expect(puts.map((p) => ({ allowed: allowed(p, origin), allowCredentials: p.allowCredentials }))).toEqual([
    { allowed: true, allowCredentials: null },
  ]);
  expect(traffic.answered).toContainEqual({ key: `PUT /api/v1/posts/${postId}`, status: 200 });
}
