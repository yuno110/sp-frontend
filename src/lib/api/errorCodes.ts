/**
 * 에러 코드 사전. 정본은 sp-docs/api-contract.md §8 이다 — 코드를 더하거나 빼면 아래의 코드 표와
 * errorCodes.test.ts 의 코드 목록을 함께 고친다.
 */

/** 복구 동작. 화면이 그곳으로 가는 링크를 붙인다(components/ui.tsx). */
export type Recovery = 'profile' | 'login' | 'signup' | 'resendVerification' | 'requestPasswordReset';

export interface Sentence {
  text: string;
  recovery?: Recovery;
}

/**
 * **사용자에게 보여줄 문장.** 화면은 서버의 `message` 대신 이것을 쓰고 코드는 보조 정보로 남긴다
 * (lib/api/client.ts 의 `describeError`). 서버의 `message` 는 코드마다 하나로 정해져 있어(§8) 코드가 남으면
 * 잃는 것이 없다.
 *
 * 문장은 사용자 말로 쓴다 — 서비스 이름·경로·상태 코드·필드 이름을 쓰지 않는다(sp-docs/plan/phase2.md §7.2 F-03).
 */
export const ERROR_SENTENCES: Record<string, Sentence> = {
  C001: { text: '입력한 내용을 확인해 주세요.' },
  C002: { text: '주소나 입력한 값의 형식이 올바르지 않습니다.' },
  C003: { text: '지원하지 않는 요청입니다.' },
  C004: { text: '요청한 내용을 찾을 수 없습니다.' },
  C005: { text: '서버에서 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.' },
  C006: { text: '지원하지 않는 형식의 요청입니다.' },
  C007: { text: '요청한 형식으로 응답할 수 없습니다.' },
  C008: { text: '보낸 내용이 허용된 크기를 넘었습니다.' },
  C009: { text: '요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.' },
  A001: { text: '로그인이 필요합니다.', recovery: 'login' },
  A002: { text: '로그인 정보가 올바르지 않습니다. 다시 로그인해 주세요.', recovery: 'login' },
  A003: { text: '로그인이 만료되었습니다. 다시 로그인해 주세요.', recovery: 'login' },
  A004: { text: '이 작업을 할 권한이 없습니다.' },

  // `M001` 의 기본 뜻은 §8.2 의 메시지 그대로다. "프로필이 아직 없음" 으로 쓰는 엔드포인트는 그 뜻을 넘긴다(아래 MY_PROFILE).
  M001: { text: '프로필을 찾을 수 없습니다.' },
  M003: { text: '이미 사용 중인 닉네임입니다.' },
  M006: { text: '이미 프로필이 등록되어 있습니다.' },
  // 탈퇴한 계정의 이메일은 다시 쓸 수 없다(requirements/member.md §3) — 그래서 「다른 이메일로」 다.
  M007: {
    text: '탈퇴한 프로필은 다시 등록할 수 없습니다. 글과 댓글을 쓰려면 다른 이메일로 새 계정을 만들어 주세요.',
    recovery: 'signup',
  },

  P001: { text: '게시글을 찾을 수 없습니다. 삭제되었을 수 있습니다.' },
  P002: { text: '이 게시글을 수정하거나 삭제할 권한이 없습니다.' },
  P003: { text: '공지를 작성하거나 변경할 권한이 없습니다.' },
  CM001: { text: '댓글을 찾을 수 없습니다. 삭제되었을 수 있습니다.' },
  CM002: { text: '이 댓글을 수정하거나 삭제할 권한이 없습니다.' },
  CM003: { text: '답글에는 답글을 달 수 없습니다.' },
  AT001: { text: '첨부 파일을 찾을 수 없습니다. 삭제되었을 수 있습니다.' },
  AT002: { text: '허용하지 않는 파일 형식입니다.' },
  AT003: { text: '한 게시글에 첨부할 수 있는 파일 수를 넘었습니다.' },
  S001: { text: '일시적인 문제로 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.' },
  S002: { text: '글과 댓글을 쓰려면 프로필을 먼저 등록해야 합니다.', recovery: 'profile' },

  AU001: { text: '계정을 찾을 수 없습니다. 탈퇴한 계정일 수 있습니다.' },
  AU002: { text: '이미 사용 중인 이메일입니다.' },
  AU003: { text: '이메일 또는 비밀번호가 일치하지 않습니다.' },
  AU004: { text: '현재 비밀번호가 일치하지 않습니다.' },
  // 잠금은 비밀번호가 맞든 틀리든, 계정이 있든 없든 같은 응답이다(§8.4) — 문장도 그것을 말하지 않는다. 잠금 시간도 적지
  // 않는다 — 값이 바뀌면 문장이 거짓이 된다(같은 절). 로그인만 내는 코드다. 잠금은 시간이 지나면 풀리고 비밀번호 재설정 확인도
  // 푼다(requirements/member.md §12.2) — 그래서 비밀번호 찾기 화면으로 안내한다(F-10). 재설정은 기다리지 않는 길로만 말하고
  // 비밀번호를 잊었다거나 틀렸다고 말하지 않는다.
  AU005: {
    text: '로그인 시도가 많아 지금은 로그인할 수 없습니다. 잠시 후 다시 시도하거나 비밀번호를 재설정해 주세요.',
    recovery: 'requestPasswordReset',
  },
  // 비밀번호가 맞은 미인증 계정이다(§8.4) — 로그인만 낸다. 메일을 잃었거나 링크가 만료됐을 수 있으므로 인증 메일을 다시 받는 화면으로
  // 안내한다(F-08).
  AU006: { text: '이메일 인증을 마쳐야 로그인할 수 있습니다.', recovery: 'resendVerification' },
  // 기본 뜻에는 안내가 없다. 인증 확인 화면은 아래 `EMAIL_VERIFICATION` 을 넘긴다.
  AU007: { text: '링크가 유효하지 않거나 만료되었습니다.' },
};

/**
 * 같은 코드가 엔드포인트마다 다른 뜻을 갖는 자리. 그 엔드포인트를 부른 화면이 `describeError` 에 넘긴다 —
 * 뜻은 api-contract.md 가 정한다. 넘기지 않은 자리는 `ERROR_SENTENCES` 의 기본 뜻을 쓴다.
 */
export type Meanings = Record<string, Sentence>;

/** api-contract.md §4.7. C008은 업로드에서만 파일 크기로 안내한다. */
export const ATTACHMENT_UPLOAD = {
  C008: { text: '파일 하나의 크기는 5MB 이하여야 합니다.' },
  P002: { text: '글 작성자만 이미지를 첨부할 수 있습니다.' },
} satisfies Meanings;

export const ATTACHMENT_DELETE: Meanings = {
  P002: { text: '글 작성자만 첨부 이미지를 삭제할 수 있습니다.' },
};

/**
 * `GET /api/v1/members/me` — 404 `M001` 은 프로필이 없거나 탈퇴한 것이다. 없으면 오류가 아니라 "가입 3단계가 아직" 이고
 * 클라이언트는 프로필 등록으로 안내한다. 이 응답으로는 둘을 가를 수 없다(api-contract.md §3) — 가르는 것은 공개 조회
 * (`GET /members/{accountId}`)의 `deleted` 다(§3.1). `features/member/useNoProfileMeanings.ts` 가 이 뜻과 아래 `WITHDRAWN_PROFILE` 중에서
 * 고른다. **남의 프로필 조회(`GET /members/{accountId}`)의 `M001` 은 이 뜻이 아니다** — 그
 * 회원의 프로필이 없다는 것이다(§3.1).
 */
export const MY_PROFILE: Meanings = {
  M001: { text: '아직 프로필을 등록하지 않았습니다.', recovery: 'profile' },
};

const WITHDRAWN: Sentence = {
  text: '탈퇴한 프로필입니다. 글과 댓글을 쓰려면 다른 이메일로 새 계정을 만들어 주세요.',
  recovery: 'signup',
};

/**
 * 내 프로필이 탈퇴한 상태의 `GET /members/me` 의 `M001` 과 글·댓글 작성의 `S002`. 두 코드는 미등록과 탈퇴를 가르지 않고
 * (api-contract.md §3.1·§5.1), 탈퇴한 프로필의 등록은 409 `M007` 이라(§3) 프로필 등록으로 안내하면 막다른 길이다. 가르는 것은
 * `GET /members/{accountId}` 의 `deleted` 다 — features/member/useNoProfileMeanings.ts 가 고른다.
 */
export const WITHDRAWN_PROFILE: Meanings = { M001: WITHDRAWN, S002: WITHDRAWN };

/**
 * 계정 탈퇴가 끝난 뒤의 로그인 만료 — 다시 로그인하라고 안내하지 않는다. 탈퇴한 계정은 로그인도 재발급도 되지 않는다
 * (api-contract.md §2.1 의 `account.deleted` 검사, §2.2 의 Refresh Token 삭제). 로그인 화면이 탈퇴를 마치지 못한 사실과
 * 함께 쓰고(pages/LoginPage.tsx), 마이페이지의 탈퇴 칸이 계정 탈퇴가 끝난 동안 쓴다 — 재발급이 응답하지 못하면 토큰이 남아
 * 그 화면에 머문다(pages/MyPage.tsx). 그 자리의 실패는 401 복구가 끝내지 못한 요청이다 — 복구하는 코드는 `A003` 이다
 * (lib/api/client.ts).
 */
export const AFTER_WITHDRAWAL: Meanings = {
  A003: { text: '로그인이 만료되었습니다.' },
};

/**
 * `POST /api/v1/accounts/email-verification/confirm` — 400 `AU007` 은 링크가 없다·만료됐다·이미 쓰였다·그 계정이 탈퇴했다를 가르지 않는다
 * (api-contract.md §2.4). 이미 쓴 링크를 다시 연 사람은 인증을 마친 사람일 수 있으므로 「이미 인증했다면 로그인하라」 를 함께 보이고
 * (requirements/member.md §11.2) 로그인으로 안내한다. 인증 화면(pages/VerifyEmailPage.tsx)이 넘긴다.
 */
export const EMAIL_VERIFICATION: Meanings = {
  AU007: { text: '링크가 유효하지 않거나 만료되었습니다. 이미 인증했다면 로그인해 주세요.', recovery: 'login' },
};

/**
 * `POST /api/v1/accounts/password-reset/confirm` — 400 `AU007` 은 링크가 없다·만료됐다·이미 쓰였다·목적이 다르다·그 계정이 탈퇴했다를
 * 가르지 않는다(api-contract.md §2.4). 같은 토큰으로 다시 보내도 같은 답이므로 새 링크를 받는 비밀번호 찾기 화면으로 안내한다. 링크의 수명은
 * 적지 않는다 — 값이 바뀌면 문장이 거짓이 된다. 재설정 화면(pages/ResetPasswordPage.tsx)이 넘긴다.
 */
export const PASSWORD_RESET: Meanings = {
  AU007: {
    text: '링크가 유효하지 않거나 만료되었습니다. 비밀번호 재설정 메일을 다시 받아 주세요.',
    recovery: 'requestPasswordReset',
  },
};

/**
 * 회원 목록의 두 조회(`GET /api/v1/accounts`, `GET /api/v1/members?accountIds=`) — 403 `A004` 는 ADMIN 이 아닌 토큰이다(api-contract.md §2.5·§3.2).
 * 기본 뜻(「이 작업을 할 권한이 없습니다」)은 누른 동작을 말하지만 이 화면은 열기만 했으므로 화면을 말한다. 판정은 서버다 — 머리글 링크를
 * 가리는 것은 편의다(security.md §5.1). 회원 목록 화면(pages/AdminMembersPage.tsx)이 넘긴다.
 */
export const ADMIN_ONLY: Meanings = {
  A004: { text: '관리자만 볼 수 있는 화면입니다.' },
};

/**
 * `C009`(요청 수 제한, api-contract.md §8.1)의 문장 — 어느 화면이든 이것 하나다(lib/api/client.ts 의 `describeError`).
 * `retryAfter` 는 응답의 `Retry-After` 초다. 있으면 그 초를 말하고, 없으면 사전의 기본 문장이다 — 코드는 어느 쪽이든 코드 자리에
 * 남는다. 한 시간 창의 제한은 수천 초가 될 수 있어(security.md §10) 60초부터는 분과 초로 말한다.
 */
export function tooManyRequests(retryAfter: number | null): string {
  if (retryAfter === null) return ERROR_SENTENCES.C009.text;
  const minutes = Math.floor(retryAfter / 60);
  const seconds = retryAfter % 60;
  const wait = [minutes > 0 ? `${minutes}분` : null, seconds > 0 ? `${seconds}초` : null].filter(Boolean).join(' ');
  return `요청이 너무 많습니다. ${wait} 뒤에 다시 시도해 주세요.`;
}

/** 응답이 아예 없는 실패 — 연결 거부·CORS 거부·타임아웃. 업무 오류와 다른 문장이다. */
export const NO_RESPONSE = '서버에 연결하지 못했습니다. 인터넷 연결을 확인하고 잠시 후 다시 시도해 주세요.';

/** 오류 응답의 모양이 아닌 실패 — 본문 없는 응답, 계약에 없는 응답, 화면 쪽 예외. */
export const UNEXPECTED = '요청을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.';

/*
 * 개발 빌드의 요청 기록 패널이 붙이는 설명 — **어느 서비스에서 난 코드인지**와 짧은 설명이다. 접두어로
 * 서비스를 식별하는 것은 §8 의 마지막 문장이 정한 규칙이다. 사용자에게 보이지 않는다.
 */
export type CodeOwner = '공통' | 'auth' | 'member' | 'board';

export interface CodeInfo {
  owner: CodeOwner;
  status: number;
  note: string;
}

export const ERROR_CODES: Record<string, CodeInfo> = {
  C001: { owner: '공통', status: 400, note: '잘못된 입력값. fieldErrors 를 본다' },
  C002: { owner: '공통', status: 400, note: '잘못된 타입' },
  C003: { owner: '공통', status: 405, note: '지원하지 않는 메서드' },
  C004: { owner: '공통', status: 404, note: '리소스 없음' },
  C005: { owner: '공통', status: 500, note: '서버 내부 오류' },
  C006: { owner: '공통', status: 415, note: '지원하지 않는 미디어 타입' },
  C007: { owner: '공통', status: 406, note: '응답할 수 있는 형식 없음' },
  C008: { owner: '공통', status: 413, note: '요청 크기 한도 초과 — 첨부의 크기 위반도 여기다(AT 가 아니다)' },
  C009: { owner: '공통', status: 429, note: '요청 수 제한 초과 — Retry-After(초)를 싣는다. 제한기를 가진 auth·member 만 낸다' },
  A001: { owner: '공통', status: 401, note: '자격증명 미제시 (헤더 없음·다른 스킴·b64token 문법 위반)' },
  A002: { owner: '공통', status: 401, note: '유효하지 않은 토큰 (사유를 가르지 않는다)' },
  A003: { owner: '공통', status: 401, note: '만료된 토큰 — 재발급 대상' },
  A004: { owner: '공통', status: 403, note: '권한 없음' },

  AU001: { owner: 'auth', status: 404, note: '계정 없음' },
  AU002: { owner: 'auth', status: 409, note: '이미 사용 중인 이메일' },
  AU003: { owner: 'auth', status: 401, note: '이메일 또는 비밀번호 불일치 (누락·빈 값도 여기다)' },
  AU004: { owner: 'auth', status: 400, note: '현재 비밀번호 불일치' },
  AU005: { owner: 'auth', status: 401, note: '로그인 잠금 — 비밀번호가 맞든 틀리든, 계정이 있든 없든 같다' },
  AU006: { owner: 'auth', status: 403, note: '이메일 미인증 — 비밀번호는 맞았다' },
  AU007: { owner: 'auth', status: 400, note: '메일 링크의 토큰 오류 전부 (유효하지 않음·만료) — A002 와 섞지 않는다' },

  M001: { owner: 'member', status: 404, note: '프로필 없음 — 내 프로필이면 미등록(가입 3단계 미완료) 또는 탈퇴' },
  M003: { owner: 'member', status: 409, note: '이미 사용 중인 닉네임' },
  M006: { owner: 'member', status: 409, note: '이미 프로필이 등록된 계정' },
  M007: { owner: 'member', status: 409, note: '탈퇴한 프로필' },

  P001: { owner: 'board', status: 404, note: '게시글 없음 (삭제된 글도 여기다)' },
  P002: { owner: 'board', status: 403, note: '게시글 권한 없음' },
  P003: { owner: 'board', status: 403, note: '공지 권한 없음 — 남의 글의 권한은 P002 다' },
  CM001: { owner: 'board', status: 404, note: '댓글 없음' },
  CM002: { owner: 'board', status: 403, note: '댓글 권한 없음' },
  CM003: { owner: 'board', status: 400, note: '답글에 답글 — 두 단계 답글' },
  AT001: { owner: 'board', status: 404, note: '첨부 없음' },
  AT002: { owner: 'board', status: 400, note: '허용하지 않는 파일 형식' },
  AT003: { owner: 'board', status: 409, note: '게시글당 첨부 수 초과 — 상태 충돌이라 409' },
  S001: { owner: 'board', status: 503, note: 'member 연동 실패 — 경보 대상. 조회·수정·삭제는 영향 없다' },
  S002: { owner: 'board', status: 403, note: '활성 프로필 없음 — 미등록(가입 3단계 미완료) 또는 탈퇴' },
};

export function describeCode(code: string | null | undefined): CodeInfo | null {
  if (!code) return null;
  return ERROR_CODES[code] ?? null;
}
