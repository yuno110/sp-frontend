import { useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { isAxiosError } from 'axios';
import { Field, Input, ErrorSummary, Panel } from '@/components/ui';
import { describeError, registerSessionNotice, type ErrorView } from '@/lib/api/client';
import { ATTACHMENT_UPLOAD } from '@/lib/api/errorCodes';
import { useAuthStore } from '@/stores/authStore';
import { uploadAttachment } from './api';
import { ATTACHMENT_MAX_BYTES, type PathId } from './types';

type UploadResult = { name: string } & (
  | { status: 'uploaded' | 'oversize' | 'stopped' | 'unknown' }
  | { status: 'failed'; error: ErrorView; noResponse: boolean }
);

function failed(name: string, error: unknown): UploadResult {
  return {
    name, status: 'failed', error: describeError(error, ATTACHMENT_UPLOAD),
    noResponse: isAxiosError(error) && !error.response,
  };
}

/** 로그인 화면에서 한 번 보이는 sessionFailure. 파일이나 요청 설정은 넣지 않는다. */
export class InterruptedUpload {
  readonly postId: PathId;
  readonly results: UploadResult[];
  readonly sessionError: ErrorView | null;

  constructor(postId: PathId, results: UploadResult[], sessionError: ErrorView | null) {
    this.postId = postId;
    this.results = results;
    this.sessionError = sessionError;
  }
}

/** 글 등록과 상세의 첨부가 같은 순서와 실패 처리를 쓴다. 같은 이름의 파일도 별개다. */
export function useAttachmentUpload(afterCreate = false) {
  // 재발급 거부는 토큰을 먼저 비워서 요청의 실패를 받기 전에 작성 화면이 내려갈 수 있다.
  // 직접 이동하거나 로그아웃할 때는 토큰이 있을 때 화면부터 떠난다(Layout의 doLogout).
  const active = useRef(true);
  const releaseNotice = useRef<(() => void) | undefined>(undefined);
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      if (useAuthStore.getState().accessToken !== null) releaseNotice.current?.();
    };
  }, []);
  const [files, setFiles] = useState<File[]>([]);
  const [results, setResults] = useState<UploadResult[]>([]);
  const [progress, setProgress] = useState<string | null>(null);

  function select(selected: File[]) {
    setFiles(selected);
    setResults([]);
  }

  /** 앞 파일의 실패가 다음 파일을 막지 않는다. 화면을 떠나거나 세션이 바뀌면 더 보내지 않는다. */
  async function upload(postId: PathId, generation: number) {
    const completed: UploadResult[] = [];
    for (const file of files) {
      if (!active.current) return;
      const name = file.name;
      if (useAuthStore.getState().sessionGeneration !== generation) {
        completed.push({ name, status: 'stopped' });
      } else if (file.size > ATTACHMENT_MAX_BYTES) {
        completed.push({ name, status: 'oversize' });
      } else {
        setProgress(`이미지를 올리고 있습니다 (${completed.length + 1}/${files.length})`);
        // 첨부의 401이 도착하기 전에 머리글 요청으로 세션이 끝나면 저장 여부는 아직 모른다.
        const sessionFailure = (error: unknown, ownRequest: boolean) => {
          const remaining = files.slice(completed.length + 1);
          return new InterruptedUpload(postId, [
            ...completed,
            ownRequest ? failed(name, error) : { name, status: 'unknown' },
            ...remaining.map((next) => ({ name: next.name, status: 'stopped' as const })),
          ], ownRequest ? null : describeError(error));
        };
        const notice = afterCreate ? registerSessionNotice(generation, sessionFailure) : undefined;
        releaseNotice.current = notice?.release;
        try {
          await uploadAttachment(postId, file, notice?.id);
          completed.push({ name, status: 'uploaded' });
        } catch (error) {
          completed.push(failed(name, error));
        } finally {
          notice?.release();
          releaseNotice.current = undefined;
        }
      }
    }
    setProgress(null);
    setFiles([]);
    setResults(completed);
    return completed;
  }

  return { files, select, upload, results, progress };
}

export function AttachmentPicker({
  files, select, disabled,
}: {
  files: File[];
  select: (files: File[]) => void;
  disabled: boolean;
}) {
  return (
    <div className="min-w-0 space-y-2">
      <Field
        label="이미지 첨부"
        hint="JPEG, PNG, GIF, WebP · 파일당 5MB 이하 · 글당 최대 10개"
      >
        <Input
          type="file"
          className="min-w-0 text-xs file:mr-3 file:cursor-pointer file:rounded file:bg-subtle file:px-2 file:py-1 file:font-medium file:text-default"
          multiple
          accept="image/jpeg,image/png,image/gif,image/webp"
          disabled={disabled}
          onChange={(e) => select(Array.from(e.currentTarget.files ?? []))}
        />
      </Field>
      <p className="text-xs text-muted">
        사진에 담긴 촬영 위치와 기기 정보도 누구나 볼 수 있습니다. 올리기 전에 확인해 주세요.
      </p>
      {files.length > 0 ? (
        <ul aria-label="선택한 이미지" className="space-y-1 text-xs text-muted wrap-anywhere">
          {files.map((file, index) => (
            <li key={index}>
              {file.name}
              {file.size > ATTACHMENT_MAX_BYTES ? (
                <span className="ml-2 text-danger-600">{ATTACHMENT_UPLOAD.C008.text}</span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export function UploadResults({ results, progress }: { results: UploadResult[]; progress: string | null }) {
  if (progress) return <p role="status" className="text-sm text-muted">{progress}</p>;
  if (!results.length) return null;
  return (
    <ul aria-label="첨부 결과" aria-live="polite" className="space-y-2 text-sm wrap-anywhere">
      {results.map((result, index) => (
        <li key={index} className="space-y-1">
          <p className="text-default">
            {result.name}
            <span className="ml-2 text-xs text-muted">
              {result.status === 'uploaded' ? '첨부 완료'
                : result.status === 'unknown' ? '첨부 결과를 확인하지 못했습니다'
                : '첨부하지 못했습니다'}
            </span>
          </p>
          {result.status === 'failed' ? (
            <ErrorSummary view={result.error} />
          ) : result.status === 'oversize' ? (
            <p className="text-danger-600">{ATTACHMENT_UPLOAD.C008.text}</p>
          ) : result.status === 'stopped' ? (
            <p className="text-danger-600">로그인 상태가 바뀌어 파일을 보내지 않았습니다.</p>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

export function CreatedPost({
  postId, results, progress = null,
}: {
  postId: PathId;
  results: UploadResult[];
  progress?: string | null;
}) {
  return (
    <Panel title="게시글이 등록되었습니다">
      <div className="space-y-3">
        <UploadResults results={results} progress={progress} />
        {results.length ? (
          <>
            <p className="text-sm text-muted">
              게시글에서 첨부 결과를 확인하고 빠진 이미지만 다시 선택해 주세요.
            </p>
            <Link className="text-sm text-accent-600 underline" to={`/posts/${postId}`}>
              게시글 보기
            </Link>
          </>
        ) : null}
      </div>
    </Panel>
  );
}
