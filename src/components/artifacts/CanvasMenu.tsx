import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { MoreHorizontal } from "lucide-react";
import { IconButton } from "../ui/IconButton";
import { Popover, PopoverOption } from "../ui/Popover";
import { RemoveQuestion } from "./RemoveQuestion";

export interface CanvasMenuProps {
  sessionId: string;
  canvasKey: string;
  title: string;
  /** The session's comments on the canvas, which Remove deletes; it asks first when there are any. */
  commentCount: number;
  onError: (message: string) => void;
}

/** A canvas row's ⋯: Remove takes the canvas off the list (`canvas_forget`); its folder stays. The Artifacts tab and the gallery share it. */
export function CanvasMenu({ sessionId, canvasKey, title, commentCount, onError }: CanvasMenuProps) {
  const [open, setOpen] = useState<"menu" | "question" | null>(null);
  const close = () => setOpen(null);
  const remove = () => {
    close();
    invoke("canvas_forget", { sessionId, key: canvasKey }).catch(() => onError("Zorvo could not remove the canvas."));
  };
  const isAsking = open === "question";
  return (
    <Popover
      isOpen={open !== null}
      onClose={close}
      role={isAsking ? "dialog" : "menu"}
      label={isAsking ? `Remove ${title}` : `More actions for ${title}`}
      align="end"
      className={isAsking ? "w-64" : "w-44"}
      trigger={
        <IconButton label={`More actions for ${title}`} size="row" aria-haspopup="menu" aria-expanded={open !== null} onClick={() => setOpen(open === null ? "menu" : null)}>
          <MoreHorizontal size={14} />
        </IconButton>
      }
    >
      {isAsking ? (
        <RemoveQuestion title={title} commentCount={commentCount} onCancel={close} onRemove={remove} />
      ) : (
        <PopoverOption description="The folder stays where it is." onSelect={() => (commentCount > 0 ? setOpen("question") : remove())}>
          Remove
        </PopoverOption>
      )}
    </Popover>
  );
}
