import type { Page, Request } from '@playwright/test';
import {
  ADMIN, ATTACHMENT, DELETE_IMAGE, IMAGE, ME, NICKNAME, NO_CONTENT, OTHER_ID, PNG, POST_DETAIL, UPLOAD,
  detailOf, fail, ok, pageOf, tokens, type Reply,
} from './api.ts';
import { expect, test } from './fixtures.ts';

const CREATE = 'POST /api/v1/posts';
const DETAIL = 'GET /api/v1/posts/1';
const DETAIL42 = 'GET /api/v1/posts/42';
const UPLOAD42 = 'POST /api/v1/posts/42/attachments';
const PROFILE = 'GET /api/v1/members/me';
const REISSUE = 'POST /api/v1/auth/reissue';
const SEA = { ...ATTACHMENT, id: 9, originalFilename: '바다.png' };
const file = (name: string, buffer = PNG) => ({ name, mimeType: 'image/png', buffer });
const picker = (page: Page) => page.getByLabel('이미지 첨부');
const results = (page: Page) => page.getByRole('list', { name: '첨부 결과' });

async function upload(page: Page, buffer = PNG) {
  await picker(page).setInputFiles(file('사진.png', buffer));
  await page.getByRole('button', { name: '이미지 올리기' }).click();
}

async function createWithFiles(page: Page, files: ReturnType<typeof file>[]) {
  await page.goto('/posts/new');
  await expect(page.getByText(/촬영 위치/)).toBeVisible();
  await page.getByLabel(/^제목/).fill('봄 풍경');
  await page.getByLabel(/^본문/).fill('사진 두 장');
  await picker(page).setInputFiles(files);
  await page.getByRole('button', { name: '등록' }).click();
}

async function filePart(request: Request) {
  const type = request.headers()['content-type'];
  expect(type).toMatch(/^multipart\/form-data; boundary=.+/);
  const form = await new Response(new Uint8Array(request.postDataBuffer()!), {
    headers: { 'Content-Type': type },
  }).formData();
  expect([...form.keys()]).toEqual(['file']);
  return form.get('file') as File;
}

test('등록된 글에 두 파일을 올리고 그 글의 갤러리에서 확인한다', async ({ page, api }) => {
  await api.login();
  const author = tokens(ME);
  const post = { ...POST_DETAIL, id: 42 };
  const files: typeof POST_DETAIL.attachments = [];
  const uploads: Request[] = [];
  api.use({
    [REISSUE]: ok(author),
    [CREATE]: ok(post, 201),
    [UPLOAD42]: async (request) => {
      uploads.push(request);
      const part = await filePart(request);
      const image = part.name === '풍경.png' ? ATTACHMENT : SEA;
      files.push(image);
      return ok(image, 201);
    },
    [DETAIL42]: () => ok({ ...post, attachments: files }),
    'GET /api/v1/posts/42/comments': ok(pageOf([], 20)),
    [IMAGE]: { status: 200, body: PNG },
    'GET /api/v1/attachments/9': { status: 200, body: PNG },
  });
  await createWithFiles(page, [file('풍경.png'), file('바다.png')]);
  await expect(page).toHaveURL(/\/posts\/42$/);
  expect(api.keys().filter((k) => k === CREATE || k.endsWith('/attachments') || k === DETAIL42))
    .toEqual([CREATE, UPLOAD42, UPLOAD42, DETAIL42]);
  expect(api.sent.find(({ key }) => key === CREATE)?.body)
    .toEqual({ title: '봄 풍경', content: '사진 두 장', category: 'FREE' });
  for (const [index, request] of uploads.entries()) {
    expect(request.headers().authorization).toBe(`Bearer ${author.accessToken}`);
    expect((await filePart(request)).name).toBe(index === 0 ? '풍경.png' : '바다.png');
  }
  const images = page.getByRole('list', { name: '첨부 이미지' }).getByRole('img');
  await expect(images).toHaveCount(2);
  await expect(images.first()).toHaveAttribute('alt', '풍경.png');
  await expect(images.last()).toHaveAttribute('alt', '바다.png');
});

test('글 등록이 거절되면 선택한 파일을 보내지 않는다', async ({ page, api }) => {
  await api.login();
  api.use({ [CREATE]: fail('C001') });
  await createWithFiles(page, [file('풍경.png'), file('바다.png')]);
  await expect(page.locator('[data-error-code="C001"]')).toBeVisible();
  await expect(page).toHaveURL(/\/posts\/new$/);
  await expect(page.getByRole('button', { name: '등록' })).toBeEnabled();
  await expect(page.getByRole('list', { name: '선택한 이미지' })).toContainText(/풍경.png.*바다.png/);
  expect(api.keys().filter((k) => k === CREATE || k.endsWith('/attachments'))).toEqual([CREATE]);
});

for (const [label, order] of [
  ['첨부만', [UPLOAD]],
  ['첨부 먼저', [UPLOAD, PROFILE]],
  ['프로필 먼저', [PROFILE, UPLOAD]],
  ['프로필로 만료 후 첨부 401', [PROFILE]],
] as const) {
  test(`등록 후 첨부 중 재발급이 거절되면 로그인에서 파일별 결과를 한 번 보인다 — ${label}`, async ({ page, context, api }) => {
    await api.login();
    const uploads: Request[] = [];
    const release = new Map<string, () => void>();
    const hold = (key: string) => new Promise<Reply>((reply) => {
      release.set(key, () => reply(fail(key === REISSUE ? 'A002' : 'A003')));
    });
    api.use({
      [CREATE]: ok(POST_DETAIL, 201),
      [UPLOAD]: (request) => {
        uploads.push(request);
        if (uploads.length === 1) return ok(ATTACHMENT, 201);
        return uploads.length === 2 ? fail('AT002') : hold(UPLOAD);
      },
    });
    await page.goto('/posts/new');
    await expect(picker(page)).toBeVisible();
    await expect(page.getByRole('banner')).toContainText(NICKNAME);
    api.use({ [REISSUE]: () => hold(REISSUE), [PROFILE]: () => hold(PROFILE) });
    await page.getByLabel(/^제목/).fill('봄 풍경');
    await page.getByLabel(/^본문/).fill('사진 네 장');
    await picker(page).setInputFiles(['풍경.png', '오류.png', '만료.png', '대기.png'].map((name) => file(name)));
    await page.getByRole('button', { name: '등록' }).click();
    await expect.poll(() => release.has(UPLOAD)).toBe(true);
    for (const key of order) {
      if (key === PROFILE) {
        await context.setOffline(true);
        await context.setOffline(false);
        await expect.poll(() => release.has(PROFILE)).toBe(true);
      }
      const expired = page.waitForResponse((r) =>
        r.status() === 401 && `${r.request().method()} ${new URL(r.url()).pathname}` === key,
      );
      release.get(key)!();
      expect(await (await expired).finished()).toBeNull();
      await expect.poll(() => release.has(REISSUE)).toBe(true);
    }
    // 새로고침 복원과 401 복구가 각각 한 번이다. 거절을 받기 전에는 두 요청의 오류가 나오지 않는다.
    expect(api.keys().filter((key) => key === REISSUE)).toHaveLength(2);
    await expect(page.getByRole('status')).toContainText('이미지를 올리고 있습니다 (3/4)');
    await expect(page.locator('[data-error-code]')).toHaveCount(0);
    release.get(REISSUE)!();
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole('heading', { name: '로그인' })).toBeVisible();
    await expect(page.getByRole('heading', { name: '게시글이 등록되었습니다' })).toBeVisible();
    const link = page.getByRole('link', { name: '게시글 보기' });
    await expect(link).toHaveAttribute('href', '/posts/1');
    const rows = results(page).getByRole('listitem');
    await expect(rows).toHaveCount(4);
    await expect(rows.nth(0)).toContainText(/풍경.png.*첨부 완료/);
    await expect(rows.nth(1)).toContainText(/오류.png.*AT002/);
    if (order.some((key) => key === UPLOAD)) {
      await expect(rows.nth(2)).toContainText(/만료.png.*A003/);
    } else {
      await expect(rows.nth(2)).toContainText(/만료.png.*첨부 결과를 확인하지 못했습니다/);
      await expect(rows.nth(2)).not.toContainText(/첨부 완료|첨부하지 못했습니다|보내지 않았습니다/);
      await expect(rows.nth(2).locator('[data-error-code]')).toHaveCount(0);
      await expect(page.getByText(/게시글에서 첨부 결과를 확인하고/)).toBeVisible();
      const snapshot = await results(page).textContent();
      const late = page.waitForResponse((r) => r.request() === uploads[2]);
      release.get(UPLOAD)!();
      const response = await late;
      expect(response.status()).toBe(401);
      expect(await response.finished()).toBeNull();
      await expect(results(page)).toHaveText(snapshot!);
    }
    await expect(rows.nth(3)).toContainText(/대기.png.*파일을 보내지 않았습니다/);
    await expect(page.locator('[data-error-code="A003"]')).toHaveCount(1);
    expect(await Promise.all(uploads.map(async (request) => (await filePart(request)).name)))
      .toEqual(['풍경.png', '오류.png', '만료.png']);
    expect(api.keys().filter((key) => key === REISSUE)).toHaveLength(2);
    await link.click();
    await expect(page).toHaveURL(/\/posts\/1$/);
    await page.getByRole('banner').getByRole('link', { name: '로그인' }).click();
    await expect(page.getByRole('heading', { name: '로그인' })).toBeVisible();
    await expect(results(page)).toHaveCount(0);
    await expect(link).toHaveCount(0);
    await expect(page.locator('[data-error-code]')).toHaveCount(0);
  });
}

test('등록 뒤 파일 하나씩 브라우저 경계와 file 파트를 보낸다. 실패해도 다음 파일과 글은 남는다', async ({ page, api }) => {
  await api.login();
  const author = tokens(ME);
  const uploads: Request[] = [];
  api.use({
    [REISSUE]: ok(author),
    [CREATE]: ok(POST_DETAIL, 201),
    [UPLOAD]: (request) => {
      uploads.push(request);
      return uploads.length === 1 ? fail('AT002') : ok(ATTACHMENT, 201);
    },
    [DETAIL]: detailOf({ ...POST_DETAIL, attachments: [ATTACHMENT] }),
    [IMAGE]: { status: 200, body: PNG },
  });
  const files = [file('오류.png', Buffer.from('bad')), file('풍경.png')];
  await createWithFiles(page, files);
  await expect(page.getByRole('heading', { name: '게시글이 등록되었습니다' })).toBeVisible();
  const rows = results(page).getByRole('listitem');
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText('오류.png');
  await expect(rows.first()).toContainText('허용하지 않는 파일 형식입니다.');
  await expect(rows.first().locator('[data-error-code="AT002"]')).toBeVisible();
  await expect(rows.last()).toContainText('풍경.png');
  await expect(rows.last()).toContainText('첨부 완료');
  expect(api.keys().filter((k) => k === CREATE || k === UPLOAD)).toEqual([CREATE, UPLOAD, UPLOAD]);
  expect(api.sent.find(({ key }) => key === CREATE)?.body)
    .toEqual({ title: '봄 풍경', content: '사진 두 장', category: 'FREE' });
  for (const [index, request] of uploads.entries()) {
    expect(request.headers().authorization).toBe(`Bearer ${author.accessToken}`);
    const part = await filePart(request);
    expect(part.name).toBe(files[index].name);
    expect(Buffer.from(await part.arrayBuffer())).toEqual(files[index].buffer);
  }
  await page.getByRole('link', { name: '게시글 보기' }).click();
  await expect(page.getByAltText('풍경.png')).toBeVisible();
  await expect(picker(page)).toBeEnabled();
  expect(api.keys().filter((k) => k === CREATE)).toHaveLength(1);
});

test('한도보다 1바이트 크면 업로드 요청도 오류 코드도 없다. 한도와 같으면 보낸다', async ({ page, api }) => {
  await api.login();
  api.use({ [UPLOAD]: fail('C008') });
  await page.goto('/posts/1');
  await expect(page.getByText(/촬영 위치/)).toBeVisible();
  api.use({ [DETAIL]: fail('C005') });
  // sp-docs/tech-stack.md §4.5 max-file-size. 구현의 상수에서 계산하지 않는다.
  await upload(page, Buffer.alloc(5_242_881));
  await expect(results(page)).toContainText('사진.png');
  await expect(results(page)).toContainText('파일 하나의 크기는 5MB 이하여야 합니다.');
  await expect(results(page).locator('[data-error-code]')).toHaveCount(0);
  expect(api.keys()).not.toContain(UPLOAD);
  await upload(page, Buffer.alloc(5_242_880));
  await expect(results(page).locator('[data-error-code="C008"]')).toBeVisible();
  await expect(results(page)).toContainText('파일 하나의 크기는 5MB 이하여야 합니다.');
  expect(api.keys().filter((k) => k === UPLOAD)).toHaveLength(1);
  expect(api.keys().filter((k) => k === DETAIL)).toHaveLength(1);
});

for (const [code, message] of [
  ['AT003', '한 게시글에 첨부할 수 있는 파일 수를 넘었습니다.'],
  ['C001', '입력한 내용을 확인해 주세요.'],
  ['P002', '글 작성자만 이미지를 첨부할 수 있습니다.'],
] as const) {
  test(`상세에서 이미지 첨부가 거절되면 파일과 함께 ${code}를 안내한다`, async ({ page, api }) => {
    await api.login();
    api.use({ [UPLOAD]: fail(code) });
    await page.goto('/posts/1');
    await expect(picker(page)).toBeVisible();
    api.use({ [DETAIL]: fail('C005') });
    await upload(page, code === 'C001' ? Buffer.alloc(0) : PNG);
    await expect(results(page)).toContainText('사진.png');
    await expect(results(page)).toContainText(message);
    await expect(results(page).locator(`[data-error-code="${code}"]`)).toBeVisible();
    expect(api.keys()).toContain(UPLOAD);
    expect(api.keys().filter((k) => k === DETAIL)).toHaveLength(1);
  });
}

test('첨부 중 토큰이 만료되면 재발급 뒤에도 파일을 multipart로 보낸다', async ({ page, api }) => {
  await api.login();
  const author = tokens(ME);
  // 같은 초의 가짜 토큰은 원래 같으므로 서명 자리를 구별한다.
  const fresh = { ...tokens(ME), accessToken: `${author.accessToken}-fresh` };
  const uploads: Request[] = [];
  api.use({
    [REISSUE]: ok(author),
    [UPLOAD]: (request) => {
      uploads.push(request);
      return uploads.length === 1 ? fail('A003') : ok(ATTACHMENT, 201);
    },
  });
  await page.goto('/posts/1');
  await expect(picker(page)).toBeVisible();
  api.use({ [REISSUE]: ok(fresh) });
  await upload(page);
  await expect(results(page)).toContainText('첨부 완료');
  expect(uploads).toHaveLength(2);
  expect(uploads.map((request) => request.headers().authorization))
    .toEqual([`Bearer ${author.accessToken}`, `Bearer ${fresh.accessToken}`]);
  expect(api.keys().filter((k) => k === UPLOAD || k === REISSUE)).toEqual([REISSUE, UPLOAD, REISSUE, UPLOAD]);
  expect(uploads[1].headers()['content-type']).toMatch(/^multipart\/form-data; boundary=.+/);
  expect(uploads[1].postDataBuffer()?.includes(PNG)).toBe(true);
});

test('응답 없이 연결이 끊기면 연결 실패만 알린다', async ({ page, api }) => {
  await api.login();
  await page.route('**/api/v1/posts/1/attachments', (route) => route.abort());
  await page.goto('/posts/1');
  await upload(page);
  await expect(results(page)).toContainText('서버에 연결하지 못했습니다.');
  await expect(results(page)).not.toContainText(/크기|5MB/);
  await expect(results(page).locator('[data-error-code]')).toHaveCount(0);
});

test('첨부 일부 성공 후 상세 재조회가 실패해도 각 파일의 결과가 남는다', async ({ page, api }) => {
  await api.login();
  await page.goto('/posts/1');
  await picker(page).setInputFiles([file('풍경.png'), file('오류.png')]);
  let sent = 0;
  api.use({
    [UPLOAD]: () => ++sent === 1 ? ok(ATTACHMENT, 201) : fail('AT003'),
    [DETAIL]: fail('C005'),
  });
  await page.getByRole('button', { name: '이미지 올리기' }).click();
  await expect(page.locator('[data-error-code="C005"]')).toBeVisible();
  const rows = results(page).getByRole('listitem');
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText('풍경.png');
  await expect(rows.first()).toContainText('첨부 완료');
  await expect(rows.last()).toContainText('오류.png');
  await expect(rows.last().locator('[data-error-code="AT003"]')).toBeVisible();
  expect(api.keys().filter((k) => k === DETAIL || k === UPLOAD)).toEqual([DETAIL, UPLOAD, UPLOAD, DETAIL]);
});

test('첨부 응답이 끊기고 재조회도 실패하면 파일명과 연결 실패가 남는다', async ({ page, api }) => {
  await api.login();
  await page.route('**/api/v1/posts/1/attachments', (route) => route.abort());
  await page.goto('/posts/1');
  await expect(picker(page)).toBeVisible();
  api.use({ [DETAIL]: fail('C005') });
  await upload(page);
  await expect(page.locator('[data-error-code="C005"]')).toBeVisible();
  await expect(results(page)).toContainText('사진.png');
  await expect(results(page)).toContainText('서버에 연결하지 못했습니다.');
  await expect(results(page)).not.toContainText(/크기|5MB/);
  await expect(results(page).locator('[data-error-code]')).toHaveCount(0);
});

for (const [label, who, secondId] of [
  ['비회원', undefined, 9],
  ['다른 일반 회원', { ...ME, accountId: OTHER_ID }, 9],
  ['다른 관리자', ADMIN, 3],
] as const) {
  test(`${label}에게는 공개 갤러리만 보이며 받은 순서대로 게시판에서 이미지를 읽는다`, async ({ page, api }) => {
    if (who) await api.login(who);
    api.use({
      [DETAIL]: detailOf({ ...POST_DETAIL, attachments: [ATTACHMENT, { ...ATTACHMENT, id: secondId, originalFilename: '바다.png' }] }),
      [IMAGE]: { status: 200, body: PNG },
      [`GET /api/v1/attachments/${secondId}`]: { status: 200, body: PNG },
    });
    const detail = page.waitForRequest((r) => new URL(r.url()).pathname === '/api/v1/posts/1');
    await page.goto('/posts/1');
    const board = new URL((await detail).url()).origin;
    expect(board).not.toBe(new URL(page.url()).origin);
    const gallery = page.getByRole('list', { name: '첨부 이미지' });
    const images = gallery.getByRole('img');
    await expect(images).toHaveCount(2);
    for (const [index, id] of [7, secondId].entries()) {
      const url = `${board}/api/v1/attachments/${id}`;
      await expect(images.nth(index)).toHaveAttribute('alt', index === 0 ? '풍경.png' : '바다.png');
      await expect(images.nth(index)).toHaveAttribute('src', url);
      await expect(gallery.getByRole('link').nth(index)).toHaveAttribute('href', url);
      await expect(images.nth(index)).toHaveJSProperty('naturalWidth', 1);
    }
    await expect(picker(page)).toHaveCount(0);
    await expect(page.getByRole('button', { name: /첨부 삭제|이미지 올리기/ })).toHaveCount(0);
  });
}

test('관리자는 본인 글에서 이미지를 올리고 삭제할 수 있다', async ({ page, api }) => {
  await api.login(ADMIN);
  api.use({
    [DETAIL]: detailOf({ ...POST_DETAIL, writerId: ADMIN.accountId, attachments: [ATTACHMENT] }),
    [IMAGE]: { status: 200, body: PNG },
  });
  await page.goto('/posts/1');
  await expect(page.getByRole('button', { name: '풍경.png 첨부 삭제' })).toBeEnabled();
  await picker(page).setInputFiles(file('바다.png'));
  await expect(page.getByRole('button', { name: '이미지 올리기' })).toBeEnabled();
});

test('작성자는 상세에서 첨부할 수 있고 403 뒤에도 남은 사진이 204 뒤에 사라진다', async ({ page, api }) => {
  await api.login();
  const author = tokens(ME);
  const writes: Request[] = [];
  let files: typeof POST_DETAIL.attachments = [];
  api.use({
    [REISSUE]: ok(author),
    [DETAIL42]: () => ok({ ...POST_DETAIL, id: 42, attachments: files }),
    'GET /api/v1/posts/42/comments': ok(pageOf([], 20)),
    [UPLOAD42]: (request) => {
      writes.push(request);
      files = [ATTACHMENT];
      return ok(ATTACHMENT, 201);
    },
    [UPLOAD]: ok(ATTACHMENT, 201),
    [IMAGE]: { status: 200, body: PNG },
    [DELETE_IMAGE]: (request) => { writes.push(request); return fail('P002'); },
  });
  await page.goto('/posts/42');
  await picker(page).setInputFiles(file('풍경.png'));
  await page.getByRole('button', { name: '이미지 올리기' }).click();
  await expect(results(page)).toContainText('첨부 완료');
  await expect.poll(() => api.keys().filter((key) => key.endsWith('/attachments') || /^GET \/api\/v1\/posts\/\d+$/.test(key)))
    .toEqual([DETAIL42, UPLOAD42, DETAIL42]);
  const image = page.getByRole('list', { name: '첨부 이미지' }).getByRole('img', { name: '풍경.png' });
  await expect(image).toBeVisible();
  await expect(image).toHaveJSProperty('naturalWidth', 1);
  const remove = page.getByRole('button', { name: '풍경.png 첨부 삭제' });
  await remove.click();
  await expect(page.locator('[data-error-code="P002"]')).toBeVisible();
  await expect(image).toBeVisible();
  api.use({ [DELETE_IMAGE]: (request) => { writes.push(request); files = []; return NO_CONTENT; } });
  await remove.click();
  await expect(image).toHaveCount(0);
  await expect(remove).toHaveCount(0);
  expect(api.keys().filter((k) => k === DELETE_IMAGE)).toHaveLength(2);
  expect(writes).toHaveLength(3);
  for (const request of writes) expect(request.headers().authorization).toBe(`Bearer ${author.accessToken}`);
});

test('두 사진 중 둘째를 지우면 그 ID로 요청하고 첫째는 남는다', async ({ page, api }) => {
  await api.login();
  const author = tokens(ME);
  const deletes: Request[] = [];
  let files = [ATTACHMENT, SEA];
  const erase = (request: Request) => {
    deletes.push(request);
    files = files.filter((image) => !request.url().endsWith(`/${image.id}`));
    return NO_CONTENT;
  };
  api.use({
    [REISSUE]: ok(author),
    [DETAIL]: () => ok({ ...POST_DETAIL, attachments: files }),
    [IMAGE]: { status: 200, body: PNG },
    'GET /api/v1/attachments/9': { status: 200, body: PNG },
    [DELETE_IMAGE]: erase,
    'DELETE /api/v1/attachments/9': erase,
  });
  await page.goto('/posts/1');
  const images = page.getByRole('list', { name: '첨부 이미지' }).getByRole('img');
  await expect(images).toHaveCount(2);
  const deleted = page.waitForResponse((response) => response.request().method() === 'DELETE');
  await page.getByRole('button', { name: '바다.png 첨부 삭제' }).click();
  expect((await deleted).status()).toBe(204);
  expect(api.keys().filter((k) => k.startsWith('DELETE '))).toEqual(['DELETE /api/v1/attachments/9']);
  expect(deletes[0].headers().authorization).toBe(`Bearer ${author.accessToken}`);
  await expect(images).toHaveCount(1);
  await expect(images).toHaveAttribute('alt', '풍경.png');
  await expect(page.getByRole('button', { name: '풍경.png 첨부 삭제' })).toBeEnabled();
});
