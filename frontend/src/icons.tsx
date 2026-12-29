import type { ReactNode } from "react";

const icon = (paths: ReactNode) => () => (
  <svg viewBox="0 0 24 24" aria-hidden="true" className="icon">
    {paths}
  </svg>
);

export const ChatsIcon = icon(<path d="M4 6h16M4 12h16M4 18h10" />);
export const SettingsIcon = icon(
  <>
    <path d="M4 8h8M18 8h2M4 16h2M12 16h8" />
    <circle cx="15" cy="8" r="3" />
    <circle cx="9" cy="16" r="3" />
  </>,
);
export const NewIcon = icon(<path d="M12 5v14M5 12h14" />);
export const CloseIcon = icon(<path d="M6 6l12 12M18 6L6 18" />);
export const SendIcon = icon(<path d="M12 19V5M6 11l6-6 6 6" />);
export const StopIcon = icon(<rect x="7" y="7" width="10" height="10" rx="1.5" className="solid" />);
export const CheckIcon = icon(<path d="M5 13l4 4L19 7" />);
export const TrashIcon = icon(<path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12" />);
export const BackIcon = icon(<path d="M15 5l-7 7 7 7" />);
export const MinusIcon = icon(<path d="M5 12h14" />);
export const TrainerIcon = icon(<path d="M4 5h16v11H10l-4 4v-4H4z" />);
export const WorkoutIcon = icon(<path d="M7 7v10M17 7v10M4 9.5v5M20 9.5v5M7 12h10" />);
export const HistoryIcon = icon(<path d="M4 19V13M10 19V5M16 19V9M21 19H3" />);
export const LikeIcon = icon(<path d="M7 11l4-7c1.500 0 2.500 1 2 3l-.5 3H19l-1.500 9H7zM7 11H4v8h3" />);
export const DislikeIcon = icon(
  <path d="M17 13l-4 7c-1.500 0-2.500-1-2-3l.5-3H5l1.500-9H17zM17 13h3V5h-3" />,
);
