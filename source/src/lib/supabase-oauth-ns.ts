import { supabase } from "@/integrations/supabase/client";

/**
 * Supabase Auth 의 OAuth 서버 네임스페이스 접근 헬퍼.
 * 라우트 파일 안에 두면 라우트 코드 분할 과정에서 헬퍼가 사라져
 * "does not provide an export named 'oauth'" 오류가 나므로 별도 모듈로 분리한다.
 */
export type OAuthNs = typeof supabase.auth.oauth;

export const oauth = (): OAuthNs => supabase.auth.oauth;
