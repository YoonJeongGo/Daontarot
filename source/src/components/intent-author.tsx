import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { getCounselorProfileFn } from "@/lib/catalog.functions";
import { safeCounselorPhoto } from "@/lib/community-types";
import { useCommunityLoad } from "@/lib/use-community-load";

function AuthorPhoto({ url }: { url: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  return (
    <img
      src={url}
      alt=""
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className="h-10 w-10 shrink-0 rounded-full object-cover"
    />
  );
}

/** Author details come only from the same public endpoint as the counselor page. */
export function IntentAuthor({
  counselorId,
  alias,
}: {
  counselorId: string | null;
  alias: string;
}) {
  const getProfile = useServerFn(getCounselorProfileFn);
  const state = useCommunityLoad(`intent-author:${counselorId ?? "none"}`, !!counselorId, () =>
    getProfile({ data: { counselorId: counselorId! } }),
  );
  const profile = state.data?.id === counselorId ? state.data : null;
  if (!profile) return <span className="break-words">{alias}</span>;
  const photo = safeCounselorPhoto(profile.photoUrl);
  return (
    <Link
      to="/counselors/$tarotistId"
      params={{ tarotistId: profile.id }}
      aria-label={`${profile.name} 상담사 프로필`}
      className="inline-flex min-h-11 max-w-full min-w-0 items-center gap-2 rounded-md py-1 align-middle underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
    >
      {photo && <AuthorPhoto key={photo} url={photo} />}
      <span className="min-w-0 break-words text-left">{profile.name}</span>
    </Link>
  );
}
