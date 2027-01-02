import { useEffect, useState } from "react";
import { authorAvatar } from "./commitAvatars";
import { Icon } from "./WorkspaceControls";
import "./AccountAvatar.css";

export default function AccountAvatar({
  name,
  email = "",
  github = true,
  size = 32,
}: {
  name: string;
  email?: string;
  github?: boolean;
  size?: number;
}) {
  const identity = JSON.stringify([email, github]);
  const [photo, setPhoto] = useState<{ identity: string; url: string | null } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    void authorAvatar(email, github)
      .catch(() => null)
      .then((url) => {
        if (active) setPhoto({ identity, url });
      });
    return () => {
      active = false;
    };
  }, [email, github, identity]);
  const url = photo?.identity === identity ? photo.url : null;
  const initials = name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => Array.from(part)[0] ?? "")
    .join("")
    .toUpperCase();
  return (
    <span
      className="account-avatar"
      style={{ width: size, height: size, fontSize: Math.round(size * 0.36) }}
      aria-hidden="true"
    >
      {url && failed !== url ? (
        <img src={url} alt="" referrerPolicy="no-referrer" onError={() => setFailed(url)} />
      ) : (
        initials || <Icon name="user-round" size={Math.round(size / 2)} />
      )}
    </span>
  );
}
