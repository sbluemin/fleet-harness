import { CommodoreAvatar } from "../../../commodore/client/commodore-avatar.js";

export function CommandBoardRecipient({ commodoreId, running, label, title }: {
  commodoreId: string;
  running: boolean;
  label: string;
  title?: string;
}) {
  return (
    <span className="command-board-quick-who" title={title}>
      <CommodoreAvatar commodoreId={commodoreId} state={running ? "running" : "idle"} size={16} label="" decorative />
      <span className="command-board-quick-who-text">{label}</span>
    </span>
  );
}
