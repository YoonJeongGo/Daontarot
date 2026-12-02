import { useEffect, useState } from "react";
import { BcDebugPanel } from "@/components/bc-debug-panel";
import { BcTestPanel } from "@/components/bc-test-panel";
import { useAdminAccess } from "@/hooks/use-admin-access";

/** Preserve existing development tools behind an explicit local opt-in. */
export function DevelopmentDiagnostics() {
  const access = useAdminAccess();
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    setEnabled(
      import.meta.env.DEV && new URLSearchParams(window.location.search).get("diagnostics") === "1",
    );
  }, []);
  return enabled && access.sessionVerified && access.isAdmin ? (
    <>
      <BcDebugPanel />
      <BcTestPanel />
    </>
  ) : null;
}
