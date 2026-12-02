import { createStart } from "@tanstack/react-start";
import { attachSupabaseAuth } from "@/integrations/supabase/auth-attacher";

/** 브라우저에서 서버 함수를 호출할 때 로그인 토큰을 함께 전달한다. */
export const startInstance = createStart(() => ({
  functionMiddleware: [attachSupabaseAuth],
}));
