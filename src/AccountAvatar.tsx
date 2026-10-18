import { Icon } from "./WorkspaceControls";
import "./AccountAvatar.css";

export default function AccountAvatar({ name, size = 32 }: { name: string; size?: number }) {
  const initials = name.trim().split(/\s+/).slice(0, 2).map((part) => Array.from(part)[0] ?? "").join("").toUpperCase();
  return <span className="account-avatar" style={{ width: size, height: size, fontSize: Math.round(size * .36) }} aria-hidden="true">{initials || <Icon name="user-round" size={Math.round(size / 2)} />}</span>;
}
