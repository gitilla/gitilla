import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ComponentProps,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import {
  defaultRepositoryLayout,
  readRepositoryLayout,
  type RepositoryLayout,
} from "./repositoryLayout";

const LayoutContext = createContext<{
  layout: RepositoryLayout;
  setLayout: Dispatch<SetStateAction<RepositoryLayout>>;
}>({ layout: defaultRepositoryLayout, setLayout: () => {} });

export function RepositoryLayoutProvider({
  repositoryPath,
  children,
}: {
  repositoryPath: string;
  children: ReactNode;
}) {
  const storageKey = `gitilla.layout:${repositoryPath}`;
  const [layout, setLayout] = useState(() => {
    let raw = null,
      legacy = null;
    try {
      raw = localStorage.getItem(storageKey);
    } catch {
      /* Layout works without storage. */
    }
    try {
      legacy = localStorage.getItem("gitilla.repositorySidebar");
    } catch {
      /* Keep the responsive default. */
    }
    const sidebarDefault =
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function" ||
      window.matchMedia("(min-width: 1151px)").matches;
    return readRepositoryLayout(raw, legacy, sidebarDefault);
  });
  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(layout));
    } catch {
      /* Keep changes for this session when storage is unavailable. */
    }
  }, [storageKey, layout]);
  return <LayoutContext value={{ layout, setLayout }}>{children}</LayoutContext>;
}

export function useLayoutValue<K extends keyof RepositoryLayout>(
  key: K,
): [RepositoryLayout[K], Dispatch<SetStateAction<RepositoryLayout[K]>>] {
  const { layout, setLayout } = useContext(LayoutContext);
  return [
    layout[key],
    (value) =>
      setLayout((current) => {
        const next = typeof value === "function" ? value(current[key]) : value;
        return current[key] === next ? current : { ...current, [key]: next };
      }),
  ];
}

export function useLayoutSection(
  key: string,
  defaultOpen = true,
): [boolean, Dispatch<SetStateAction<boolean>>] {
  const { layout, setLayout } = useContext(LayoutContext);
  const isOpen = typeof layout.sections[key] === "boolean" ? layout.sections[key] : defaultOpen;
  return [
    isOpen,
    (value) =>
      setLayout((current) => {
        const previous =
          typeof current.sections[key] === "boolean" ? current.sections[key] : defaultOpen;
        const open = typeof value === "function" ? value(previous) : value;
        return previous === open
          ? current
          : { ...current, sections: { ...current.sections, [key]: open } };
      }),
  ];
}

export function LayoutDetails({
  section,
  defaultOpen = true,
  onToggle,
  ...props
}: Omit<ComponentProps<"details">, "open"> & { section: string; defaultOpen?: boolean }) {
  const [open, setOpen] = useLayoutSection(section, defaultOpen);
  return (
    <details
      {...props}
      data-layout-section={section}
      open={open}
      onToggle={(event) => {
        if (event.target !== event.currentTarget) return;
        setOpen(event.currentTarget.open);
        onToggle?.(event);
      }}
    />
  );
}
