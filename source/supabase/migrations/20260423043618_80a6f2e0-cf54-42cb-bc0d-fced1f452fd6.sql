-- avatars 버킷의 SELECT 정책을 좁혀서 listing 차단
-- 개별 파일 직접 접근(public URL)은 가능하지만, 목록 조회는 본인 폴더만 가능
DROP POLICY IF EXISTS "Avatar images are publicly accessible" ON storage.objects;

-- 본인 폴더 파일만 listing/조회 가능 (인증된 사용자)
CREATE POLICY "Users can list their own avatars"
ON storage.objects FOR SELECT
TO authenticated
USING (
  bucket_id = 'avatars'
  AND auth.uid()::text = (storage.foldername(name))[1]
);

-- 공개 URL을 통한 직접 접근은 storage.objects의 SELECT가 아니라
-- 버킷 public 플래그로 제어되므로, 위 정책만으로 listing은 차단되고
-- public URL 직접 접근은 정상 동작합니다.