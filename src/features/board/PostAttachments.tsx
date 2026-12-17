import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react';
import { Button, ErrorBox } from '@/components/ui';
import { ATTACHMENT_DELETE } from '@/lib/api/errorCodes';
import { useAuthStore } from '@/stores/authStore';
import { attachmentUrl, deleteAttachment } from './api';
import { AttachmentPicker, UploadResults, type useAttachmentUpload } from './AttachmentUpload';
import type { Attachment, PostDetail } from './types';

function GalleryImage({ file }: { file: Attachment }) {
  const [failed, setFailed] = useState(false);
  const url = attachmentUrl(file.id);
  return (
    <a href={url} target="_blank" rel="noreferrer" className="block text-sm text-default hover:underline">
      {failed ? (
        <span className="flex aspect-[4/3] items-center justify-center bg-subtle p-3 text-xs text-muted">
          이미지를 불러오지 못했습니다.
        </span>
      ) : (
        <img
          src={url}
          alt={file.originalFilename}
          className="aspect-[4/3] w-full rounded bg-subtle object-contain"
          onError={() => setFailed(true)}
        />
      )}
      <span className="mt-2 block wrap-anywhere">{file.originalFilename}</span>
    </a>
  );
}

export function PostAttachments({
  postId, files, mine, upload,
}: {
  postId: string;
  files: Attachment[];
  mine: boolean;
  upload: ReturnType<typeof useAttachmentUpload>;
}) {
  const client = useQueryClient();
  const key = ['post', postId];
  const remove = useMutation({
    mutationFn: deleteAttachment,
    onSuccess: (_, id) => {
      // 204에는 목록이 없다. 그 파일만 빼고, 삭제 전에 시작한 상세 조회가 다시 덮지 않게 새로 읽는다.
      client.setQueryData<PostDetail>(key, (old) =>
        old ? { ...old, attachments: old.attachments.filter((file) => file.id !== id) } : old,
      );
      return client.invalidateQueries({ queryKey: key, exact: true });
    },
  });
  if (!mine && !files.length && !upload.results.length && !upload.progress) return null;
  const busy = upload.progress !== null || remove.isPending;

  return (
    <div className="mt-4 space-y-3 border-t border-line-soft pt-4">
      {files.length > 0 ? (
        <ul aria-label="첨부 이미지" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {files.map((file) => (
            <li key={file.id} className="min-w-0 rounded-md border border-line-soft p-2">
              <GalleryImage file={file} />
              {mine ? (
                <div className="mt-1 flex justify-end">
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 py-1 text-xs text-danger-600 hover:underline"
                    aria-label={`${file.originalFilename} 첨부 삭제`}
                    disabled={busy}
                    onClick={() => remove.mutate(file.id)}
                  >
                    <Trash2 size={13} /> 첨부 삭제
                  </button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      <ErrorBox error={remove.error} meanings={ATTACHMENT_DELETE} />
      {mine ? (
        <form
          className="space-y-3"
          onSubmit={async (event) => {
            event.preventDefault();
            if (busy || !upload.files.length) return;
            const form = event.currentTarget;
            const generation = useAuthStore.getState().sessionGeneration;
            const results = await upload.upload(postId, generation);
            form.reset();
            // 성공했거나 응답이 끊겨 저장 여부를 모를 때만 서버의 목록을 확인한다.
            const refresh = results?.some((file) =>
              file.status === 'uploaded' ||
              (file.status === 'failed' && file.noResponse),
            );
            if (refresh && useAuthStore.getState().sessionGeneration === generation) {
              await client.invalidateQueries({ queryKey: key, exact: true });
            }
          }}
        >
          <AttachmentPicker files={upload.files} select={upload.select} disabled={busy} />
          <Button type="submit" disabled={!upload.files.length || busy}>이미지 올리기</Button>
        </form>
      ) : null}
      <UploadResults results={upload.results} progress={upload.progress} />
    </div>
  );
}
