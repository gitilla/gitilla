import { useI18n } from "./i18n";
import type { CommitSignature } from "./commitSignatures";
import { Icon } from "./WorkspaceControls";
import "./SignatureBadge.css";

const looks = { verified: ["verified", "shield-check"], bad: ["bad", "shield-alert"], revoked: ["bad", "shield-alert"], expired: ["neutral", "shield"], other: ["neutral", "shield"], unknown: ["neutral", "shield"], unchecked: ["neutral", "shield"] } as const;

/** Whether the signature of a commit is good: an icon in the graph, with its name in the details. */
export default function SignatureBadge({ signature, label = false }: { signature: CommitSignature; label?: boolean }) {
  const { t } = useI18n();
  const [look, icon] = looks[signature.status];
  const title = [t(`signature.${signature.status}Description`), signature.signer, signature.key].filter(Boolean).join("\n");
  return <span className={`signature-badge signature-${look}`} title={title} {...(label ? {} : { role: "img", "aria-label": t(`signature.${signature.status}`) })}><Icon name={icon} size={13} />{label && t(`signature.${signature.status}`)}</span>;
}
