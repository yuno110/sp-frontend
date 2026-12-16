import { ADD_COMMENT, ADMIN, COMMENTS, LIST_COMMENTS, ME, NO_CONTENT, POST_DETAIL, THREADS, fail, ok, pageOf } from './api.ts';
import { expect, test } from './fixtures.ts';

test('답글을 부모 아래에 받은 순서로 표시하고 최상위 수와 활성 수를 구별한다', async ({ page, api }) => {
  await api.login();
  api.use(THREADS);
  await page.goto('/posts/1');
  const main = page.getByRole('main');
  await expect(main.getByRole('heading', { name: '댓글 4', exact: true })).toBeVisible();
  await expect(main.getByText('최상위 댓글 2개')).toBeVisible();
  const deleted = main.getByRole('listitem').filter({ hasText: '삭제된 댓글입니다' });
  await expect(deleted.getByRole('list', { name: '답글' })).toHaveText(/남은 답글/);
  // 남은 답글은 내 것이다. 지운 부모 자체에는 링크도 버튼도 없다.
  await expect(deleted.getByRole('link')).toHaveCount(1);
  await expect(deleted.getByRole('button')).toHaveText(['수정', '삭제']);
  const active = main.getByRole('listitem').filter({ hasText: '짧은 댓글' });
  const replies = active.getByRole('list', { name: '답글' });
  await expect(replies.getByRole('listitem')).toHaveText([/먼저 쓴 답글/, /나중에 쓴 답글/]);
  await expect(replies.getByRole('button', { name: '답글 쓰기' })).toHaveCount(0);
  await expect(active.getByRole('button', { name: '답글 쓰기' })).toHaveCount(1);
  await expect(replies.getByRole('listitem').last().getByRole('button')).toHaveCount(0);
});

test('답글 쓰기 → 수정 → 삭제 후 글과 댓글을 다시 읽는다', async ({ page, api }) => {
  await api.login();
  await page.goto('/posts/1');
  const parent = page.getByRole('listitem').filter({ hasText: '짧은 댓글' });
  await parent.getByRole('button', { name: '답글 쓰기' }).click();
  const input = parent.getByRole('textbox', { name: '답글', exact: true });
  const child = {
    id: 42, parentId: 6, writerId: ME.accountId, writerNickname: '글쓴이',
    content: '답글 본문', deleted: false, createdAt: '2026-10-27T10:30:00',
  };
  const edited = { ...child, content: '바꾼 본문' };
  const update = 'PUT /api/v1/comments/42';
  const remove = 'DELETE /api/v1/comments/42';
  let stored: typeof child | null = null;
  api.use({
    [ADD_COMMENT]: () => {
      stored = child;
      return ok(child, 201);
    },
    [update]: () => {
      stored = edited;
      return ok(edited);
    },
    [remove]: () => {
      stored = null;
      return NO_CONTENT;
    },
    [LIST_COMMENTS]: () => ok(pageOf([COMMENTS[0], { ...COMMENTS[1], replies: stored ? [stored] : [] }], 20)),
    'GET /api/v1/posts/1': (request) => ok({ ...POST_DETAIL, commentCount: stored ? 3 : 2, liked: request.headers().authorization ? false : null }),
  });
  await input.fill(child.content);
  await parent.getByRole('button', { name: '답글 등록' }).click();
  const reply = parent.getByRole('list', { name: '답글' });
  await expect(reply).toContainText(child.content);
  await expect(input).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '댓글 3' })).toBeVisible();
  await expect(page.getByText('최상위 댓글 2개')).toBeVisible();
  await reply.getByRole('button', { name: '수정' }).click();
  await reply.getByLabel('답글 수정').fill(edited.content);
  await reply.getByRole('button', { name: '저장' }).click();
  await expect(reply).toContainText(edited.content);
  await reply.getByRole('button', { name: '삭제' }).click();
  await expect(reply).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '댓글 2' })).toBeVisible();
  expect(api.sent.filter(({ key }) => [ADD_COMMENT, update, remove].includes(key))).toEqual([
    { key: ADD_COMMENT, body: { parentId: 6, content: child.content } },
    { key: update, body: { content: edited.content } },
    { key: remove, body: null },
  ]);
});

for (const code of ['CM003', 'CM001', 'P001'] as const) {
  test(`답글 등록 실패 ${code} 안내가 그 부모에게 남는다`, async ({ page, api }) => {
    await api.login();
    api.use({ [ADD_COMMENT]: fail(code) });
    await page.goto('/posts/1');
    const parent = page.getByRole('listitem').filter({ hasText: '짧은 댓글' });
    await parent.getByRole('button', { name: '답글 쓰기' }).click();
    const input = parent.getByRole('textbox', { name: '답글', exact: true });
    await input.fill('작성하던 답글');
    await parent.getByRole('button', { name: '답글 등록' }).click();
    await expect(parent.locator(`form [data-error-code="${code}"]`)).toBeVisible();
    await expect(input).toHaveValue('작성하던 답글');
  });
}

test('마지막 페이지에서 지운 부모의 마지막 답글을 지우면 남은 페이지로 돌아간다', async ({ page, api }) => {
  await api.login();
  const firstReply = {
    id: 23, parentId: 1, deleted: false, writerId: ME.accountId, writerNickname: '나',
    content: '첫 페이지 답글', createdAt: '2026-10-27T10:40:00',
  };
  const first = Array.from({ length: 20 }, (_, i) => ({
    ...COMMENTS[1], id: i + 1, content: `최상위 ${i + 1}`, replies: i === 0 ? [firstReply] : [],
  }));
  const last = {
    ...COMMENTS[0], id: 21, deleted: true, writerId: null, writerNickname: null, content: null,
    replies: [
      { id: 22, parentId: 21, deleted: false, writerId: ME.accountId, writerNickname: '나',
        content: '마지막 답글', createdAt: '2026-10-27T10:30:00' },
    ],
  };
  let removed = false;
  api.use({
    'GET /api/v1/posts/1': () => ok({ ...POST_DETAIL, commentCount: removed ? 21 : 22 }),
    [LIST_COMMENTS]: (request) => {
      const params = new URL(request.url()).searchParams;
      const page = Number(params.get('page'));
      return ok({
        ...pageOf(page === 0 ? first : removed ? [] : [last], Number(params.get('size'))),
        page, first: page === 0, last: page === 1 || removed,
        totalPages: removed ? 1 : 2, totalElements: removed ? 20 : 21,
      });
    },
    'DELETE /api/v1/comments/22': () => {
      removed = true;
      return NO_CONTENT;
    },
  });
  await page.goto('/posts/1');
  const main = page.getByRole('main');
  await expect(main.getByText(/· 댓글 22$/)).toBeVisible();
  await expect(main.getByRole('heading', { name: '댓글 22', exact: true })).toBeVisible();
  await expect(main.getByText('최상위 댓글 21개')).toBeVisible();
  await expect(main.getByText('1 / 2 · 전체 21건')).toBeVisible();
  await main.getByRole('button', { name: '다음' }).click();
  await expect(main.getByText('2 / 2 · 전체 21건')).toBeVisible();
  await expect(main.getByText('마지막 답글')).toBeVisible();
  await main.getByRole('list', { name: '답글' }).getByRole('button', { name: '삭제' }).click();
  await expect(main.getByText('최상위 20', { exact: true })).toBeVisible();
  await expect(main.getByText('첫 페이지 답글')).toBeVisible();
  await expect(main.getByText(/· 댓글 21$/)).toBeVisible();
  await expect(main.getByRole('heading', { name: '댓글 21', exact: true })).toBeVisible();
  await expect(main.getByText('최상위 댓글 20개')).toBeVisible();
  await expect(main.getByRole('button', { name: '다음' })).toHaveCount(0);
  await expect(main.getByText('삭제된 댓글입니다')).toHaveCount(0);
});

test('로그인하지 않으면 읽기만 가능하고 관리자는 다른 작성자의 답글을 고치거나 지울 버튼이 없다', async ({ page, api }) => {
  api.use(THREADS);
  await page.goto('/posts/1');
  const main = page.getByRole('main');
  await expect(main.getByText('남은 답글')).toBeVisible();
  await expect(main.getByRole('listitem').getByRole('button')).toHaveCount(0);
  await api.login(ADMIN);
  await page.reload();
  await expect(main.getByRole('button', { name: '답글 쓰기' })).toBeVisible();
  await expect(main.getByRole('list', { name: '답글' })).toHaveCount(2);
  await expect(main.getByRole('list', { name: '답글' }).getByRole('button')).toHaveCount(0);
  await expect(main.getByRole('listitem').getByRole('button', { name: '삭제' })).toHaveCount(1);
});
