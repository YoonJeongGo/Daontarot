-- Fail closed until a caller-authorized, independently verified image promotion
-- path is available. A client can call Storage directly, so application-only
-- decoding does not secure the final object namespace. Existing files and read
-- policies are preserved. No bucket is made public and no data is deleted.
BEGIN;
CREATE POLICY "Final avatars require verified promotion insert"
ON storage.objects AS RESTRICTIVE FOR INSERT TO authenticated
WITH CHECK (bucket_id <> 'avatars');
CREATE POLICY "Final avatars require verified promotion update"
ON storage.objects AS RESTRICTIVE FOR UPDATE TO authenticated
USING (bucket_id <> 'avatars') WITH CHECK (bucket_id <> 'avatars');
-- Owner deletion remains available under the existing ownership policy.
-- This migration deliberately does not install a privileged upload bypass.
COMMIT;
