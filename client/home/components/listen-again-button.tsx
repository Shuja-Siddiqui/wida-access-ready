import { useEffect, useState } from "react";
import { Loader2, Pause, Play, Volume2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

interface ListenAgainButtonProps {
  onListen?: () => void;
  onStop?: () => void;
  onToggle?: () => void;
  speaking?: boolean;
  paused?: boolean;
  loading?: boolean;
  played?: boolean;
  disabled?: boolean;
  domain?: import("./session-ui-styles").SessionDomainKey;
  fullWidth?: boolean;
  label?: string;
  className?: string;
}

export function ListenAgainButton({
  onListen,
  onStop,
  onToggle,
  speaking = false,
  paused = false,
  loading = false,
  played = false,
  disabled = false,
  fullWidth = false,
  label,
  className,
}: ListenAgainButtonProps) {
  const idleLabel = label ?? (played ? "Listen again" : "Play");
  const buttonLabel = speaking ? "Pause" : paused ? "Play" : idleLabel;

  const handleClick = () => {
    if (onToggle) {
      onToggle();
      return;
    }
    if (speaking && onStop) {
      onStop();
      return;
    }
    onListen?.();
  };

  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      disabled={disabled}
      onClick={handleClick}
      className={cn(
        "h-9 gap-2 text-muted-foreground hover:text-foreground font-normal",
        fullWidth && "w-full",
        speaking && "text-primary",
        disabled && "opacity-60 pointer-events-none",
        className,
      )}
    >
      {loading && !speaking && !paused ? (
        <Loader2 className="w-3.5 h-3.5 animate-spin" />
      ) : speaking ? (
        <Pause className="w-3.5 h-3.5 fill-current" />
      ) : paused ? (
        <Play className="w-3.5 h-3.5 fill-current" />
      ) : (
        <Volume2 className="w-3.5 h-3.5" />
      )}
      {loading && !speaking && !paused ? "Loading voice" : buttonLabel}
    </Button>
  );
}

export function SessionVoiceButton({
  speaking,
  paused,
  loading,
  onToggle,
  resetKey,
  listenLabel,
  className,
}: {
  speaking: boolean;
  paused: boolean;
  loading: boolean;
  onToggle: () => void;
  resetKey?: string | number;
  listenLabel?: string;
  className?: string;
}) {
  const [played, setPlayed] = useState(false);

  useEffect(() => {
    setPlayed(false);
  }, [resetKey]);

  useEffect(() => {
    if (speaking || paused) setPlayed(true);
  }, [speaking, paused]);

  return (
    <ListenAgainButton
      onToggle={onToggle}
      speaking={speaking}
      paused={paused}
      loading={loading}
      played={played}
      label={played ? "Listen again" : listenLabel}
      className={cn(
        "bg-background/95 border border-border/70 shadow-sm hover:bg-background",
        className,
      )}
    />
  );
}

export function SessionVoiceBar(props: {
  speaking: boolean;
  paused: boolean;
  loading: boolean;
  onToggle: () => void;
  resetKey?: string | number;
  listenLabel?: string;
}) {
  return (
    <div className="shrink-0 flex h-12 sm:h-14 items-center justify-end">
      <SessionVoiceButton {...props} />
    </div>
  );
}
