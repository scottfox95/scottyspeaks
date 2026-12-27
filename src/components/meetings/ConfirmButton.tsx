import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../ui/button";

/** A button that says what will happen before it happens. */
export function ConfirmButton({
  label,
  ariaLabel,
  message,
  action,
  disabled,
  onConfirm,
}: {
  label: string;
  ariaLabel?: string;
  message: string;
  action: string;
  disabled: boolean;
  onConfirm: () => void;
}) {
  const { t } = useTranslation();
  const [asking, setAsking] = useState(false);
  const asked = useRef(false);
  if (!asking)
    return (
      <Button
        size="sm"
        variant="ghost"
        // Focus comes back here once the question is answered.
        autoFocus={asked.current}
        disabled={disabled}
        aria-label={ariaLabel}
        onClick={() => {
          asked.current = true;
          setAsking(true);
        }}
      >
        {label}
      </Button>
    );
  return (
    <div
      role="group"
      aria-label={message}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        // Answers this question only, not the dialog it may be in.
        event.preventDefault();
        event.stopPropagation();
        setAsking(false);
      }}
      className="flex flex-wrap items-center gap-2"
    >
      <p className="text-sm">{message}</p>
      <Button
        size="sm"
        variant="outline"
        disabled={disabled}
        onClick={() => {
          setAsking(false);
          onConfirm();
        }}
      >
        {action}
      </Button>
      <Button
        size="sm"
        variant="ghost"
        autoFocus
        disabled={disabled}
        onClick={() => setAsking(false)}
      >
        {t("common.cancel")}
      </Button>
    </div>
  );
}
