import { useEffect, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useAuth } from "@/lib/auth";
import { useForumLoad } from "@/lib/use-forum-load";
import { useSupportMutation } from "@/lib/support-client";
import * as api from "@/lib/news-media.functions";
import { Button } from "./ui/button";
import { SupportFeedback, SupportLoadState, supportInput } from "./support-ui";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogAction,
  AlertDialogCancel,
} from "./ui/alert-dialog";

function Photo({
  postId,
  id,
  manage,
  owner,
  index,
}: {
  postId: string;
  id: string;
  manage: boolean;
  owner: string | null;
  index: number;
}) {
  const read = useServerFn(owner ? api.readSignedNewsMediaFn : api.readNewsMediaFn);
  const load = useForumLoad(`news-photo:${owner}:${postId}:${id}:${manage}`, true, () =>
    read({ data: { postId, id, manage } }),
  );
  const [url, setUrl] = useState<{ data: unknown; value: string } | null>(null);
  useEffect(() => {
    const timer = window.setInterval(load.reload, 60_000);
    return () => window.clearInterval(timer);
  }, [load.reload]);
  useEffect(() => {
    if (!load.data) return;
    const bytes = Uint8Array.from(atob(load.data.base64), (c) => c.charCodeAt(0));
    const value = URL.createObjectURL(new Blob([bytes], { type: load.data.mime }));
    setUrl({ data: load.data, value });
    return () => URL.revokeObjectURL(value);
  }, [load.data]);
  return (
    <>
      {load.loading && <p role="status">사진 불러오는 중</p>}
      {load.error && <p role="alert">사진을 볼 수 없어요.</p>}
      {load.data && url?.data === load.data && (
        <img
          src={url.value}
          alt={`첨부 사진 ${index + 1}`}
          className="max-h-96 w-full rounded-lg object-contain"
        />
      )}
    </>
  );
}
export function NewsMediaGallery({
  postId,
  manage = false,
  revision = 0,
  remove,
  reorder,
  disabled = false,
}: {
  postId: string;
  manage?: boolean;
  revision?: number;
  remove?: (id: string) => void;
  reorder?: (ids: string[]) => void;
  disabled?: boolean;
}) {
  const { user, loading } = useAuth();
  const owner = user?.id ?? null;
  const list = useServerFn(owner ? api.listSignedNewsMediaFn : api.listNewsMediaFn);
  const state = useForumLoad(`news-photos:${owner}:${postId}:${manage}:${revision}`, !loading, () =>
    list({ data: { postId, manage } }),
  );
  return (
    <div className="space-y-3" aria-label="첨부 사진">
      <SupportLoadState {...state} />
      {state.data?.items.map((item, index) => (
        <figure key={`${owner}:${item.id}`} className="space-y-2">
          <Photo postId={postId} id={item.id} manage={manage} owner={owner} index={index} />
          {remove && (
            <Button
              type="button"
              variant="outline"
              disabled={disabled}
              onClick={() => remove(item.id)}
            >
              사진 {index + 1} 빼기
            </Button>
          )}
          {reorder && (
            <div className="flex flex-wrap gap-2">
              {([-1, 1] as const).map((offset) => (
                <Button
                  key={offset}
                  type="button"
                  variant="outline"
                  disabled={
                    disabled || index + offset < 0 || index + offset >= state.data!.items.length
                  }
                  onClick={() => {
                    const ids = state.data!.items.map((item) => item.id);
                    [ids[index], ids[index + offset]] = [ids[index + offset], ids[index]];
                    reorder(ids);
                  }}
                >
                  사진 {index + 1} {offset < 0 ? "위로" : "아래로"}
                </Button>
              ))}
            </div>
          )}
        </figure>
      ))}
    </div>
  );
}
export function NewsMediaEditor({
  ownerId,
  postId,
  revision,
  disabled,
  changed,
}: {
  ownerId: string;
  postId: string;
  revision: number;
  disabled: boolean;
  changed: () => Promise<void>;
}) {
  const status = useServerFn(api.newsMediaStatusFn);
  const capability = useForumLoad(`news-photo-capability:${ownerId}`, true, () => status(), false);
  const upload = useServerFn(api.uploadNewsMediaFn),
    remove = useServerFn(api.removeNewsMediaFn),
    reorder = useServerFn(api.reorderNewsMediaFn);
  const mutation = useSupportMutation(ownerId);
  const [file, setFile] = useState<File | null>(null),
    [removing, setRemoving] = useState<string | null>(null);
  const uploadFile = async () => {
    if (!file || disabled) return;
    const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
    const fingerprint = Array.from(new Uint8Array(digest), (n) =>
      n.toString(16).padStart(2, "0"),
    ).join("");
    void mutation.run(
      "news-photo-upload",
      { postId, revision, fingerprint },
      async (requestId) => {
        const form = new FormData();
        form.set("postId", postId);
        form.set("revision", String(revision));
        form.set("requestId", requestId);
        form.set("photo", file);
        await upload({ data: form });
        await changed();
      },
      () => setFile(null),
    );
  };
  return (
    <section className="space-y-3" aria-label="소식 사진 편집">
      <h3 className="font-semibold">사진</h3>
      <NewsMediaGallery
        postId={postId}
        manage
        revision={revision}
        disabled={disabled || mutation.pending}
        remove={setRemoving}
        reorder={(ids) => {
          const data = { postId, revision, ids };
          void mutation.run(
            "news-photo-reorder",
            data,
            async (requestId) => {
              await reorder({ data: { ...data, requestId } });
              await changed();
            },
            () => {},
          );
        }}
      />
      <SupportFeedback {...mutation} />
      <SupportLoadState {...capability} />
      {capability.data?.available ? (
        <>
          <label className="block">
            <span>사진 선택</span>
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className={supportInput}
              disabled={disabled || mutation.pending}
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
          </label>
          <Button
            type="button"
            disabled={disabled || mutation.pending || !file}
            onClick={() => void uploadFile()}
          >
            사진 추가
          </Button>
          <p className="text-sm text-muted-foreground">
            사진은 세 장까지 추가할 수 있어요. 게시하면 함께 공개돼요.
          </p>
        </>
      ) : (
        capability.data && <p>지금은 사진을 추가할 수 없어요.</p>
      )}
      {disabled && <p className="text-sm">본문을 저장한 뒤 사진을 변경해 주세요.</p>}
      <AlertDialog
        open={!!removing}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogTitle>사진 빼기</AlertDialogTitle>
          <AlertDialogDescription>
            초안에서 뺄까요? 게시 중인 사진은 다시 게시하거나 게시를 중단하면 내려가요.
          </AlertDialogDescription>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (!removing) return;
                const data = { id: removing, postId, revision };
                void mutation.run(
                  "news-photo-remove",
                  data,
                  async (requestId) => {
                    await remove({ data: { ...data, requestId } });
                    await changed();
                  },
                  () => setRemoving(null),
                );
              }}
            >
              사진 빼기
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
