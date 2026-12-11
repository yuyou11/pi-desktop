// Where each conversation was scrolled to.
//
// Switching sessions remounts the transcript, so without this every old conversation
// would jump to the bottom (or to the top) instead of the place the user left it at.

export interface ScrollSpot {
  /** Offset inside the transcript, in pixels; a fallback when the anchor row is gone. */
  top: number;
  /** Whether the user was following the newest message. */
  stick: boolean;
  /**
   * The first row in view and its distance below the viewport's top edge (negative when the row
   * starts above it). A windowed transcript uses this instead of the pixel offset: rows above are
   * only estimated, so their total height is not the same on the way back.
   */
  key?: string;
  offset?: number;
}

const spots = new Map<string, ScrollSpot>();

export const savedScroll = (id: string) => spots.get(id) ?? null;
export const rememberScroll = (id: string, spot: ScrollSpot) => void spots.set(id, spot);
/** The session moved on while it was closed: open it at the newest message instead. */
export const forgetScroll = (id: string) => void spots.delete(id);
