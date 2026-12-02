import { Loader2 } from "lucide-react";
import { Button, type ButtonProps } from "@/components/ui/button";

export interface CancelActionButtonProps extends ButtonProps {
  loading?: boolean;
  loadingText?: string;
}

export function CancelActionButton({
  loading,
  loadingText = "취소 진행 중",
  children,
  ...props
}: CancelActionButtonProps) {
  return (
    <Button {...props}>
      {loading ? (
        <>
          <Loader2 className="h-4 w-4 animate-spin" />
          {loadingText}
        </>
      ) : (
        children
      )}
    </Button>
  );
}
