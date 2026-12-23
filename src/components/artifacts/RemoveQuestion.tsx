import { useId } from "react";
import { Button } from "../ui/Button";

/** Asked in a popover before an item is taken off the list, when the user's comments on it are deleted with it. */
export function RemoveQuestion({ title, commentCount, onCancel, onRemove }: { title: string; commentCount: number; onCancel: () => void; onRemove: () => void }) {
  const questionId = useId();
  return (
    <div className="flex flex-col gap-2.5 p-2">
      <span id={questionId} className="break-words text-ui text-fg">
        {`Remove ${title}? Its ${commentCount} ${commentCount === 1 ? "comment is" : "comments are"} deleted too.`}
      </span>
      <div className="flex justify-end gap-2">
        <Button variant="ghost" size="sm" autoFocus aria-describedby={questionId} onClick={onCancel}>
          Cancel
        </Button>
        <Button variant="danger" size="sm" onClick={onRemove}>
          Remove
        </Button>
      </div>
    </div>
  );
}
