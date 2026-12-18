import { useState, type DragEvent } from "react";

export function useFileDrop(select: (file: File) => void) {
  const [isDragging, setDragging] = useState(false);
  return { isDragging, dropHandlers: {
    onDragOver(event: DragEvent) {
      event.preventDefault();
      setDragging(true);
    },
    onDragLeave() { setDragging(false); },
    onDrop(event: DragEvent) {
      event.preventDefault();
      setDragging(false);
      const file = event.dataTransfer.files.item(0);
      if (file) select(file);
    },
  } };
}
