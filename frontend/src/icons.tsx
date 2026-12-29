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
