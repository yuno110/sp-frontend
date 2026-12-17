# sp-frontend

이 프로젝트의 **프론트엔드 화면**이다. `sp-auth`·`sp-member`·`sp-board` 세 서비스를 호출하는 클라이언트이고, 서비스가 아니다.

> 2026-10-20에 확인용 도구로 시작해 같은 날 **제품 화면으로 승격됐다**(`sp-docs/plan/phase1.md` D-08·D-09). **분류가 바뀐 것이고 코드가 바뀐 것이 아니다** — 아직 제품 수준이 아닌 자리는 아래 「한계」가 가리키는 목록에 있다.

## 띄우기

세 서비스가 먼저 떠 있어야 한다. MySQL과 `application-local.yml`은 각 저장소의 `CLAUDE.md`를 본다.

**가입한 계정은 인증 메일의 링크로 인증해야 로그인된다.** 로컬은 Mailpit 으로 메일을 받는다. 버전과 접속 방법은 `sp-auth/README.md` 「Mailpit — 로컬의 SMTP」를 따른다. Mailpit 이 꺼져 있으면 계정은 만들어지지만 메일이 나가지 않는다.

```bash
# 메일 (다른 터미널)
mailpit

# 세 서비스 (각자 다른 터미널)
cd ../sp-auth   && ./gradlew bootRun --args='--spring.profiles.active=local'   # :8083
cd ../sp-member && ./gradlew bootRun --args='--spring.profiles.active=local'   # :8081
cd ../sp-board  && ./gradlew bootRun --args='--spring.profiles.active=local'   # :8082

# 화면
pnpm install
pnpm dev        # http://localhost:3000
```

**포트 3000을 바꾸지 않는다.** 세 서비스의 `cors.allowed-origins`가 그 값이다.

| 스크립트 | |
| --- | --- |
| `pnpm dev` | 개발 서버 (:3000) |
| `pnpm typecheck` | 타입 검사 |
| `pnpm test:run` | 단위 테스트 |
| `pnpm build` | 프로덕션 빌드 |
| `pnpm test:e2e` | 브라우저 테스트 — 프로덕션 빌드를 :3000 에 띄우고 API 는 스텁으로 답한다. 세 서비스는 띄우지 않고, 3000 번이 비어 있어야 한다 |
| `pnpm test:e2e:live` | 실제 서비스와의 브라우저 테스트 — 세 서비스와 Mailpit 을 먼저 띄운다. 프로덕션 빌드를 직접 모드로 :3000 에 띄우고 화면 흐름을 처음부터 끝까지 밟는다. 3000 번이 비어 있어야 하고, 실행마다 데이터가 남는다(아래 「실제 서비스와의 e2e」) |

## 화면

| 경로 | 무엇을 보는가 |
| --- | --- |
| `/signup` | **가입** — 계정을 만든다(auth). 화면은 로그인하지 않고 「메일을 확인하세요」 로 끝난다 — 인증 전의 로그인은 **403 `AU006`**이다 |
| `/verify-email` | 메일의 링크가 여는 **이메일 인증**. 토큰은 주소의 fragment(`#token=…`)에 있고 화면이 읽은 뒤 주소창에서 지운다. **확인은 버튼을 눌러야 보낸다** — 여는 것만으로는 보내지 않는다(`sp-docs/security.md` §12) |
| `/verify-email/resend` | 인증 메일 다시 받기. 계정이 있든 없든 같은 답(202)이고 같은 문장이다 |
| `/reset-password/request` | 비밀번호 찾기(재설정 메일 요청). 계정이 있든 없든 같은 답(202)이고 같은 문장이다. 로그인 화면에서 간다 |
| `/reset-password` | 메일의 링크가 여는 비밀번호 재설정. 토큰은 fragment(`#token=…`)에 있고 화면이 읽은 뒤 주소창에서 지운다. 새 비밀번호를 넣고 제출해야 보낸다. 성공(204)은 토큰을 주지 않아 로그인으로 안내한다 |
| `/login` | 로그인. 누락·빈 값·형식 오류도 **401 `AU003`**이다 (400이 없다). 인증 전의 계정은 **403 `AU006`**이고 인증 메일을 다시 받는 화면으로 안내한다. 로그인한 뒤 프로필이 없으면 프로필 등록으로 간다 |
| `/signup/profile` | 프로필 등록(member). 인증하고 처음 로그인한 계정이 여기로 온다. 두 서비스가 `sub`로 이어지는 자리 |
| `/posts` | 목록·카테고리 탭·검색·정렬·페이징. 무인증으로 열려 있다. 전체 탭의 첫 페이지 위에 최근 공지를 따로 받아 보인다 — 서버에 「고정」 상태는 없다. 글마다 좋아요 수를 보인다 |
| `/posts/:id` | 상세 + 댓글. 상세에만 `content`가 있다. 로그인했으면 좋아요를 누르고 취소한다(`PUT`·`DELETE`) — 버튼의 상태와 수는 그 응답이다. 토큰 없이 받은 상세의 `liked` 는 `null`(누구인지 모른다)이라 버튼 대신 로그인 안내다 |
| `/posts/new` | **작성 — board가 member 내부 API를 호출한다**(`sp-docs/api-contract.md` §4.2). 카테고리를 고르고, 공지 선택지는 ADMIN 에게만 보인다 — 판정은 서버다(**403 `P003`**) |
| `/posts/mine` | 내가 쓴 글. 조회 키는 쿼리 파라미터가 아니라 JWT `sub` |
| `/me` | 마이페이지. **한 화면에 두 서비스가 필요하다** — 이메일·가입일은 auth, 닉네임은 member |
| `/members/:accountId` | 작성자 프로필. 탈퇴한 프로필도 **200**이고 `nickname`이 `"탈퇴한 회원"`이다 |
| `/tokens` | **개발 빌드에서만 있다.** `A001`·`A002`·`A003`의 경계를 눈으로 본다. 프로덕션 빌드에서는 목록으로 간다 |

개발 빌드(`pnpm dev`)에서는 화면 아래 **요청 기록** 패널이 요청마다 서비스·상태·에러 코드·`fieldErrors`를 남긴다(재발급 왕복도 남는다). **이것은 개발자 패널이고 제품 화면이 사용자에게 보여줄 것이 아니다** — 프로덕션 빌드(`pnpm build`)에는 패널이 없고 기록도 모으지 않는다(`sp-docs/plan/phase2.md` §7.1, `F-01`). 정본을 인용하는 안내문과 토큰 claim(`sub`·`role`·`exp`) 표시, 오류 응답의 모양이 아닌 실패의 원문도 개발 빌드에서만 보인다.

## 직접 확인해 볼 수 있는 것

**member를 내려 보는 것.** `sp-member`만 끄고 글을 쓰면 **503 `S001`**이고, 조회·수정·삭제는 계속 된다. `adr/0012`가 비용으로 수용한 동작이다. **`pnpm test:e2e:live` 는 이 흐름을 자동화하지 않는다** — 테스트가 서비스를 내리고 올리는 것은 그 항목의 범위를 넘는다(`sp-docs/plan/phase2.md` §7.2 `F-06`). 손으로 본다.

1. 세 서비스와 화면을 띄우고(「띄우기」) 로그인한다. 글을 하나 써 둔다
2. `sp-member` 를 띄운 터미널에서 그것만 끈다
3. 새 글을 등록한다 — 글이 만들어지지 않고, 화면이 `S001` 의 문장(`src/lib/api/errorCodes.ts`)과 코드 `S001` 을 보인다. 써 둔 글에 댓글을 등록해도 같다 — member 를 부르는 동작은 글·댓글 생성이다(`sp-docs/api-contract.md` §4.2)
4. 써 둔 글을 목록에서 열어 수정하고 지운다 — 둘 다 된다
5. `sp-member` 를 다시 띄운다

**프로필 없이 글을 쓰는 것.** 인증하고 로그인했지만 프로필을 등록하지 않은 계정으로 작성하면 **403 `S002`**다. 그 상태는 정상이고(`sp-docs/api-contract.md` §9.1), 로그인·탈퇴는 된다 — 로그인하면 프로필 등록으로 간다.

**닉네임을 바꾸는 것.** 과거 글의 작성자 이름이 바뀌지 않는다 — 스냅샷이고 의도된 동작이다(`adr/0003`).

## 실제 서비스와의 e2e

`pnpm test:e2e:live` 는 프로덕션 빌드에서 세 서비스를 직접 부른다. 설정은 `playwright.live.config.ts`, 흐름은 `e2e/live/flows.spec.ts` 에 있다. F-06 은 `sp-docs/plan/phase2.md` §7.2, F-16 은 `sp-docs/plan/phase2-frontend-integration.md` 에서 정한다.

### 실행 준비

1. 로컬 MySQL 을 준비한다. 아래 각 서비스의 `README.md` 「로컬 실행」에 따라 `application-local.yml` 을 채운다. **이미 파일이 있어도** 각 예제에 추가된 줄을 확인한다. 세 서비스의 CORS 허용 오리진과 메일 링크의 기준 주소는 테스트 화면의 오리진과 맞춘다.
   - **auth** — `sp-auth/README.md` 「Mailpit — 로컬의 SMTP」에서 AU-14 가 고정한 버전과 실행 방법을 확인해 Mailpit 을 먼저 띄운다. `sp-auth/src/main/resources/application-local.yml.example` 의 `spring.mail.*`(SMTP 접속·인증), `mail.from`, `mail.frontend-base-url`(`FRONTEND_BASE_URL`), `rate-limit.rules` 의 한도 덮음(AU-19)을 확인한다.
   - **member** — `sp-member/README.md` 「로컬 템플릿은 요청 수 제한의 한도를 덮는다」와 `sp-member/src/main/resources/application-local.yml.example` 의 `rate-limit.rules.check-nickname.limit` 를 확인한다(M-15). 한 주소에서 반복 가입하므로 두 서비스 모두 로컬 한도를 쓴다. **요청 수 제한 자체는 이 테스트에서 검증하지 않는다.**
   - **board** — `sp-board/README.md` 와 `sp-board/src/main/resources/application-local.yml.example` 에 따라 `attachment.storage-root`(`ATTACHMENT_STORAGE_ROOT`)와 `view-count.hmac-secret`(`VIEW_COUNT_HMAC_SECRET`)을 채운다. 저장 루트는 미리 만든 쓰기 가능한 전용 디렉터리의 절대 경로를 권한다. 환경변수까지 반영한 실제 경로를 정리할 때 쓴다. 비밀키는 로컬에서만 관리한다.
2. 세 서비스를 `local` 프로파일로 띄우고 3000 번을 비운다. 테스트가 띄우고 내리는 것은 화면 서버뿐이다.
3. 이 저장소에서 `pnpm test:e2e:live` 를 실행한다. `.env.local` 의 모드와 무관하게 직접 모드로 빌드한다. 실패 시 `test-results/` 의 trace 에 메일 링크나 인증 정보가 담길 수 있어 외부에 공유하지 않는다.

흐름마다 화면에서 새 일반 회원으로 가입하고, 쓴 글을 지운 뒤 탈퇴한다. 가입 인증·비밀번호 재설정은 Mailpit 에서 해당 수신 주소와 목적이 맞는 메일만 읽는다. 새 비밀번호 로그인, 자유·질문 탭의 필터, 좋아요와 취소, 부모 댓글을 지운 뒤의 답글, `e2e/live/pixel.png` 업로드·갤러리 표시·삭제까지 확인한다. ADMIN 회원 조회(F-11)와 공지 작성은 스텁으로 검증한다.

모든 흐름에서 CSP 위반, 실패한 API 요청, 허용되지 않은 preflight 를 검사한다. 좋아요의 PUT·DELETE 와 첨부 업로드·삭제는 브라우저의 OPTIONS 에 board 가 직접 답했는지도 본다. 갤러리는 내려받은 바이트가 파일과 같고 브라우저가 그 이미지를 표시해야 통과한다.

### e2e 가 남긴 데이터

탈퇴와 삭제 뒤에도 행이 남고, 첨부를 지워도 저장 루트의 파일은 남는다. Mailpit 도 메일을 보관한다. 중간에 실패하면 계정·토큰이나 글이 활성 상태일 수 있다. 테스트는 DB·저장 루트·메일함을 직접 청소하지 않는다.

**로컬에서 사람이 한 계정씩 정리한다.** 세 스키마가 같은 MySQL 에 있는 경우의 절차다. 테스트와 서비스의 쓰기·주기 작업을 멈추고 아래 단계를 같은 연결에서 진행한다. `DROP`·`TRUNCATE`·스키마 변경은 쓰지 않는다.

**1. 대상을 확인한다.** `EMAIL_PREFIX` 로 후보를 찾는다. 실행 시각과 계정 정보를 대조해 이번 실행이 만든 계정만 고른다. ADMIN seed(`account.id = 1`)는 제외한다. 선택한 이메일은 메일 정리에 필요하므로 계정을 지우기 전에 따로 기록한다.

```sql
SELECT id, email, deleted, created_at FROM sp_auth.account
 WHERE email LIKE 'e2e-live-%@example.com' AND role = 'USER' AND id <> 1;

-- 두 NULL 자리에 확인한 계정 하나의 번호와 이메일 문자열을 넣는다.
SET @candidate = NULL, @mail = NULL;
SET @uid = (SELECT id FROM sp_auth.account
 WHERE id = @candidate AND id <> 1 AND role = 'USER'
   AND email LIKE 'e2e-live-%@example.com' AND CAST(email AS BINARY) = CAST(@mail AS BINARY));
SELECT @uid, @mail;
```

**2. 연관 데이터와 파일을 확인한다.** 번호가 NULL 이거나 다른 계정과 데이터가 섞였으면 멈춘다. 아래 첫 세 조회는 각각 0건이어야 한다. 다른 글의 댓글·좋아요를 지우면 그 글의 집계가 어긋난다. 조회 기록도 타인·비로그인 조회가 섞이면 자동으로 귀속을 판단하지 않는다.

```sql
SELECT c.id, c.post_id FROM sp_board.comment c JOIN sp_board.post p ON p.id = c.post_id
 WHERE @uid <> 1 AND ((c.writer_id = @uid) XOR (p.writer_id = @uid));
SELECT l.id, l.post_id FROM sp_board.post_like l JOIN sp_board.post p ON p.id = l.post_id
 WHERE @uid <> 1 AND ((l.account_id = @uid) XOR (p.writer_id = @uid));
SELECT v.id, v.post_id FROM sp_board.post_view v JOIN sp_board.post p ON p.id = v.post_id
 WHERE @uid <> 1 AND ((v.viewer_key = CONCAT('a:', @uid)) XOR (p.writer_id = @uid));

-- 삭제 표시된 첨부도 포함한다. 이 결과와 실행 당시의 저장 루트를 함께 기록한다.
SELECT p.writer_id, p.id AS post_id, a.id, a.storage_key, a.original_filename, a.deleted
  FROM sp_board.attachment a JOIN sp_board.post p ON p.id = a.post_id
 WHERE p.writer_id = @uid AND p.writer_id <> 1;
```

**3. 지울 행의 수를 확인한다.** 아래 삭제문과 같은 조건·순서다. 예상과 다르거나 첨부 파일의 소유를 확인할 수 없으면 진행하지 않는다.

```sql
SELECT COUNT(*) FROM sp_board.comment
 WHERE writer_id = @uid AND writer_id <> 1 AND parent_id IS NOT NULL;
SELECT COUNT(*) FROM sp_board.comment
 WHERE writer_id = @uid AND writer_id <> 1 AND parent_id IS NULL;
SELECT COUNT(*) FROM sp_board.post_like
 WHERE account_id = @uid AND account_id <> 1;
SELECT COUNT(*) FROM sp_board.post_view
 WHERE post_id IN (SELECT id FROM sp_board.post WHERE writer_id = @uid AND writer_id <> 1);
SELECT COUNT(*) FROM sp_board.attachment
 WHERE post_id IN (SELECT id FROM sp_board.post WHERE writer_id = @uid AND writer_id <> 1);
SELECT COUNT(*) FROM sp_board.post
 WHERE writer_id = @uid AND writer_id <> 1;
SELECT COUNT(*) FROM sp_member.member
 WHERE account_id = @uid AND account_id <> 1;
SELECT COUNT(*) FROM sp_auth.account_token
 WHERE account_id = @uid AND account_id <> 1;
SELECT COUNT(*) FROM sp_auth.refresh_token
 WHERE account_id = @uid AND account_id <> 1;
SELECT COUNT(*) FROM sp_auth.login_attempt
 WHERE email_key = @mail AND @uid <> 1;
SELECT COUNT(*) FROM sp_auth.account
 WHERE id = @uid AND id <> 1 AND email = @mail AND role = 'USER';
```

**4. 승인한 대상만 지운다.** 답글을 부모보다 먼저 지우고, 글과 계정에 딸린 행을 먼저 지운다. 문장별 영향 행 수를 3단계와 대조한다. 오류가 나거나 수가 다르면 즉시 `ROLLBACK;` 하고 멈춘다. 모두 일치할 때만 직접 `COMMIT;` 한다.

```sql
START TRANSACTION;
DELETE FROM sp_board.comment
 WHERE writer_id = @uid AND writer_id <> 1 AND parent_id IS NOT NULL;
DELETE FROM sp_board.comment
 WHERE writer_id = @uid AND writer_id <> 1 AND parent_id IS NULL;
DELETE FROM sp_board.post_like
 WHERE account_id = @uid AND account_id <> 1;
DELETE FROM sp_board.post_view
 WHERE post_id IN (SELECT id FROM sp_board.post WHERE writer_id = @uid AND writer_id <> 1);
DELETE FROM sp_board.attachment
 WHERE post_id IN (SELECT id FROM sp_board.post WHERE writer_id = @uid AND writer_id <> 1);
DELETE FROM sp_board.post
 WHERE writer_id = @uid AND writer_id <> 1;
DELETE FROM sp_member.member
 WHERE account_id = @uid AND account_id <> 1;
DELETE FROM sp_auth.account_token
 WHERE account_id = @uid AND account_id <> 1;
DELETE FROM sp_auth.refresh_token
 WHERE account_id = @uid AND account_id <> 1;
DELETE FROM sp_auth.login_attempt
 WHERE email_key = @mail AND @uid <> 1;
DELETE FROM sp_auth.account
 WHERE id = @uid AND id <> 1 AND email = @mail AND role = 'USER';
-- 여기서 멈춰 문장별 건수를 확인한다.
```

**5. 커밋을 확인한 뒤 파일과 메일을 정리한다.** 롤백했거나 커밋 여부가 불명확하면 둘 다 그대로 둔다.

- **첨부** — 2단계에 기록한 각 `storage_key` 가 UUID 이고 더는 `sp_board.attachment` 에서 참조되지 않는지 재확인한다. 실행 당시 저장 루트 바로 아래에서 그 키와 이름이 정확히 같은 일반 파일만 하나씩 지운다. 원본 파일명은 경로로 쓰지 않는다. 경로·소유가 불명확하거나 링크인 경우 멈춘다. 기록에 없는 파일은 건드리지 않는다.
- **메일** — `sp-auth/README.md` 의 Mailpit 웹 화면에서 1단계의 이메일로 수신자를 검색한다. 받는 주소 전체, 실행 시각과 제목(이메일 인증·비밀번호 재설정)을 대조해 해당 메일만 선택해 삭제한다. 재발송분과 실패한 흐름도 확인한다. 메일함 전체를 비우지 않는다.

## 한계

- **제품 수준이 아닌 자리가 있다.** 무엇이 비어 있는지는 `CLAUDE.md` 의 「제품으로서 비어 있는 것」이 적는다 — **여기에 옮겨 적지 않는다.** 그것을 받는 자리는 `sp-docs/plan/phase2.md` §7 의 `F-xx` 다(배포 오리진은 같은 문서 §2)
- **만료 토큰을 이 화면에서 만들 수 없다.** 개인키로 서명해야 하고 그 키는 이 저장소에 없다. `/tokens`는 `A001`·`A002`만 재현한다. "만료 + claim 계약 위반이 겹칠 때 member는 `A002`, auth·board는 `A003`"(`api-contract.md` §8.5의 `D-05` 실측)은 서버 쪽에서 서명한 토큰으로 측정한 것이고 여기서 재현되지 않는다
- 단위 테스트가 덮는 것은 서비스 주소 배정, 검색 파라미터 조합 규칙, 에러 표시가 `fieldErrors`를 버리지 않는지, 화면마다 보이는 문구가 내부 구조를 설명하지 않는지(검사 목록과 그 양성 대조), 프로덕션 화면의 문장이 「~다」 체로 끝나지 않는지, 에러 코드마다 사용자 문장이 있고 코드가 보조 정보로 남는지, 복구 안내와 같은 코드의 다른 뜻을 따르는지, 탈퇴한 프로필을 프로필 등록으로 보내지 않는지, 사전에 없는 코드와 응답 없음을 어떻게 보이는지, 필드 오류가 입력칸 옆이나 요약에 남는지, 글 수정 폼이 화면이 열린 뒤 받은 글로 입력칸을 한 번만 채워 다시 받은 값이 입력을 덮지 않는지, 보호된 화면에서 세션이 끝나거나 새로고침 복원이 실패해 로그인으로 가면 그 실패를 로그인 화면이 한 번 이어 보이는지, 공개 화면이면 머리글 아래에서 그 자리에서 보이는지, 로그아웃이 본문에 그 세션의 Refresh Token 을 싣는지, 로그아웃이 실패하면 토큰을 남기고 그 실패를 보이는지, 되살리는 동안 머리글이 로그인·비로그인 어느 쪽 링크도 그리지 않는지, 가입 화면이 계정을 만든 뒤 로그인하지 않고 메일을 확인하라고 하는지, 인증 화면이 주소창에서 토큰을 지우고 버튼을 누르기 전에는 확인하지 않는지와 확인의 결과(마침·`AU007`·실패·토큰 없음)를 어떻게 보이는지, 재발송의 202 가 이메일에 상관없이 같은 문장이고 `C001` 이 입력칸 옆인지, 로그인의 `AU006` 이 재발송으로 안내하는지, 로그인한 뒤 프로필이 없으면 프로필 등록으로 가고 있거나 탈퇴한 프로필이면 목록으로 가는지, 계정 생성·로그인 요청 뒤에 비밀번호를 저장소·스토어·캐시·주소 기록에 남기지 않는지, 비밀번호와 인증 링크의 토큰을 싣는 요청의 실패를 화면과 스토어가 요청 본문 없이 쥐는지, 프로필을 등록하면 머리글이 그 닉네임을 보이는지, 프로필 등록 화면이 새로고침 복원이 끝날 때까지 그려지지 않는지, 탈퇴가 계정 → 프로필 순서로 부르고 첫 단계가 실패하면 둘째를 부르지 않는지, 둘째의 `M001` 을 끝난 것으로 보는지, 둘째가 실패하면 첫 단계부터 다시 시도하게 하고 다시 시도할 수 없게 되면 그 사실을 보이는지, 계정 탈퇴 뒤의 실패가 다시 로그인하라고 하지 않는지, 서버에 알리지 않고 토큰만 지우는 버튼이 마이페이지에 없는지, 재발급·로그인과 인증 메일의 두 요청에 토큰을 붙이지 않는지, 개발 전용 표시가 프로덕션 모드에서 빠지는지, 영속 저장소에 Refresh Token 만 남고 로그아웃하면 비는지, 영속 저장소에 접근할 수 없으면 메모리로 동작하는지, 같은 Refresh Token 의 재발급을 합치되 끝난 재발급은 다시 쓰지 않고 앞 세션의 재발급은 기다리지 않는지, 새로고침 뒤 그것이 끝날 때까지 보호된 경로만 판정을 미루는지, 재발급 실패가 계약의 거부(401 `A002`·`A003`)일 때만 토큰을 비우는지, 그 사이 토큰이 바뀌었으면(로그아웃·다시 로그인·탈퇴) 재발급이 어떻게 끝났든 토큰도 이유도 원요청도 건드리지 않는지, 요청을 보낸 뒤 세션이 바뀌었으면 그 요청의 401 로 재발급하지 않고 다시 보내지 않는지, 요청을 기다리는 사이에 세션이 바뀌면 끝난 로그아웃과 탈퇴가 지금 세션에 손대지 않고 탈퇴의 둘째 단계가 지금 세션의 토큰으로 나가지 않는지, 로그아웃과 탈퇴에서 떠나는 화면이 다시 묻지 않는지, 나중에 시작한 로그인이 늦은 응답에 덮이지 않고 로그인을 낸 뒤에 누른 로그아웃이 그 늦은 응답에 되돌려지지 않는지, 로그인한 뒤 갈 곳을 묻는 사이에 로그아웃하거나 다른 로그인을 시작했으면 옮겨 가지 않는지, 계정 생성이 세션에 손대지 않는지, 화면을 떠난 뒤 온 응답이 화면을 옮기지 않는지, 세션이 바뀌면 앞 세션의 조회 결과가 화면과 캐시에 남지 않고 늦게 온 답이 들어오지 않으며 화면의 조회가 다시 묻는지, 재발급만으로는 캐시와 입력이 그대로인지, 토큰이 빠진 로그인 응답을 로그인 실패로 다루는지, 토큰 실험 화면의 수동 재발급이 세션을 바꾸지 않는지, 탈퇴와 겹친 재발급의 순서, 프로덕션 빌드에만 CSP 를 넣고 그 `connect-src` 를 빌드 환경값에서 만드는지, 입력칸의 이름이 라벨 글자뿐이고 안내와 오류가 그 입력칸의 설명으로 이어지는지, 브라우저 테스트의 라우트 목록이 라우터와 같은지, 색 토큰의 글자와 면의 대비가 4.5:1 이상인지(조합은 문자열 하나에 함께 쓴 글자와 면만 잰다)다
- 브라우저 테스트(`pnpm test:e2e`)가 덮는 것은 개발 전용이 아닌 라우트마다 axe-core 의 serious·critical 위반이 없는지, 360px·640px·768px 폭에서 가로 스크롤이 없는지, 그 폭들에서 라벨 자리의 낱말이 줄에서 쪼개지지 않는지, 글 목록의 제목 칸과 글 상세의 제목 줄이 좁게 눌리지 않는지, 가입(계정 → 메일의 링크로 인증 → 로그인 → 프로필)·로그인·글 작성을 키보드만으로 끝낼 수 있고 Tab 으로 옮긴 자리가 보이는지, 인증 링크를 열면 주소창에서 토큰이 사라지고 확인 요청이 나가지 않는지, 로그아웃할 때 떠나는 화면이 다시 묻지 않는지, CSP 위반이 콘솔에 나오지 않는지다. **API 는 스텁이다** — 세 서비스와 함께 도는지와 CORS 는 덮지 않고, 그것은 아래 `pnpm test:e2e:live` 가 덮는다
- 실제 서비스와의 브라우저 테스트(`pnpm test:e2e:live`)가 덮는 것은 위 「실제 서비스와의 e2e」의 2차 흐름과 함께 가입이 Mailpit 이 받은 인증 메일의 링크로 인증하고 로그인해 프로필까지 만들고 로그인 상태인지(메일의 링크가 화면의 인증 경로 모양인지, 링크를 연 화면이 주소창에서 토큰을 지우고 누르기 전에는 확인하지 않는지), 인증 전의 로그인이 `AU006` 과 재발송 안내를 보이고 다시 받은 메일의 링크로 인증하면 로그인되는지, 새로고침 뒤 로그인 상태가 이어지는지, 글 작성 → 상세 → 수정 → 삭제와 댓글 작성 → 수정 → 삭제의 단계마다 화면에 반영되는지, 내 글에 방금 쓴 글이 보이는지, 닉네임을 바꿔도 과거 글의 작성자 이름이 그대로인지, 탈퇴가 한 동작으로 끝나고 로그인 상태가 아닌지, 로그아웃 뒤 보호된 경로가 로그인으로 가는지, 글 상세에서 로그아웃해도 저장된 조회수가 오르지 않는지, 흐름마다 CSP 위반과 브라우저가 실패로 끝낸 요청과 서비스가 허용하지 않은 preflight 가 없는지, 세 서비스가 preflight 에 직접 답했고 board 가 글 수정의 `PUT` preflight 를 허용하는지다. **member 를 내린 `S001` 은 덮지 않는다**(「직접 확인해 볼 수 있는 것」). 화면의 오리진은 3000 번 하나다 — 배포 오리진은 아직 없다

정본은 전부 [`sp-docs`](https://github.com/yuno110/sp-docs)에 있다.
