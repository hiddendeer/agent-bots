import {
  lazy,
  Suspense,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
const Report = lazy(() => import("./Markdown"));
export function Markdown({ text }: { text: string }) {
  return (
    <Suspense fallback={<p>正在排版…</p>}>
      <Report text={text} />
    </Suspense>
  );
}
import {
  X,
  Check,
  ChevronDown,
  LoaderCircle,
  Clock3,
  PauseCircle,
  AlertCircle,
} from "lucide-react";
import { taskStatusLabel, type Task } from "./data";
import { avatarToneIndex } from "./squads";

export interface SelectOption {
  value: string;
  label: string;
  title?: string;
  disabled?: boolean;
  dividerBefore?: boolean;
}

export function Select({
  value,
  onChange,
  options,
  name,
  placeholder = "请选择",
  ariaLabel,
  variant = "field",
  icon,
  disabled = false,
  className = "",
  align = "start",
  maxMenuWidth,
}: {
  value: string;
  onChange: (value: string) => void;
  options: SelectOption[];
  name?: string;
  placeholder?: string;
  ariaLabel?: string;
  variant?: "field" | "ghost" | "icon";
  icon?: ReactNode;
  disabled?: boolean;
  className?: string;
  align?: "start" | "end";
  maxMenuWidth?: number;
}) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [menuStyle, setMenuStyle] = useState<CSSProperties>({});
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  const selectedIndex = options.findIndex((o) => o.value === value);
  const selected = selectedIndex >= 0 ? options[selectedIndex] : undefined;

  const findEnabledIndex = (start: number, step: 1 | -1) => {
    if (!options.length) return -1;
    let idx = start;
    for (let i = 0; i < options.length; i++) {
      if (idx < 0) idx = options.length - 1;
      if (idx >= options.length) idx = 0;
      if (!options[idx].disabled) return idx;
      idx += step;
    }
    return -1;
  };

  useLayoutEffect(() => {
    if (!open || !triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const gap = 6;
    const margin = 8;
    const spaceBelow = vh - rect.bottom - margin - gap;
    const spaceAbove = rect.top - margin - gap;
    const openUp = spaceBelow < 180 && spaceAbove > spaceBelow;
    const maxHeight = Math.max(
      120,
      Math.min(280, openUp ? spaceAbove : spaceBelow),
    );
    const minWidth = Math.max(
      variant === "icon" ? 156 : Math.round(rect.width),
      132,
    );
    const capWidth = Math.min(vw - margin * 2, maxMenuWidth ?? 340);
    const maxWidth = Math.max(minWidth, capWidth);

    const style: CSSProperties = {
      position: "fixed",
      zIndex: 60,
      minWidth: `${Math.min(minWidth, vw - margin * 2)}px`,
      maxWidth: `${maxWidth}px`,
      maxHeight: `${maxHeight}px`,
    };
    if (openUp) {
      style.bottom = `${Math.max(margin, vh - rect.top + gap)}px`;
    } else {
      style.top = `${Math.max(margin, rect.bottom + gap)}px`;
    }
    if (align === "end") {
      const right = Math.max(margin, vw - rect.right);
      style.right = `${Math.min(right, vw - margin - Math.min(minWidth, vw - margin * 2))}px`;
    } else {
      const estimatedW = Math.min(minWidth, vw - margin * 2);
      const maxLeft = Math.max(margin, vw - margin - estimatedW);
      style.left = `${Math.max(margin, Math.min(rect.left, maxLeft))}px`;
    }
    setMenuStyle(style);
  }, [open, options.length, align, maxMenuWidth, variant]);

  useEffect(() => {
    if (!open) return;
    setActiveIndex(
      selectedIndex >= 0 && !options[selectedIndex]?.disabled
        ? selectedIndex
        : Math.max(0, findEnabledIndex(0, 1)),
    );
  }, [open, selectedIndex, options.length]);

  useEffect(() => {
    if (!open || !menuRef.current) return;
    const menu = menuRef.current;
    const active = menu.querySelector<HTMLElement>('[data-active="true"]');
    if (!active) return;
    const mRect = menu.getBoundingClientRect();
    const aRect = active.getBoundingClientRect();
    if (aRect.top < mRect.top) {
      menu.scrollTop -= mRect.top - aRect.top + 4;
    } else if (aRect.bottom > mRect.bottom) {
      menu.scrollTop += aRect.bottom - mRect.bottom + 4;
    }
  }, [activeIndex, open]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent | MouseEvent) => {
      const target = e.target as Node;
      if (
        triggerRef.current?.contains(target) ||
        menuRef.current?.contains(target)
      ) {
        return;
      }
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    const onResize = () => setOpen(false);
    const onScroll = (e: Event) => {
      if (menuRef.current?.contains(e.target as Node)) return;
      setOpen(false);
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open]);

  function commit(opt: SelectOption) {
    if (opt.disabled) return;
    setOpen(false);
    if (opt.value !== value) onChange(opt.value);
    triggerRef.current?.focus();
  }

  function onTriggerKeyDown(e: ReactKeyboardEvent<HTMLButtonElement>) {
    if (disabled) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!open) {
        setOpen(true);
        return;
      }
      const next = findEnabledIndex(activeIndex + 1, 1);
      if (next >= 0) setActiveIndex(next);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) {
        setOpen(true);
        return;
      }
      const prev = findEnabledIndex(activeIndex - 1, -1);
      if (prev >= 0) setActiveIndex(prev);
    } else if (e.key === "Home" && open) {
      e.preventDefault();
      const first = findEnabledIndex(0, 1);
      if (first >= 0) setActiveIndex(first);
    } else if (e.key === "End" && open) {
      e.preventDefault();
      const last = findEnabledIndex(options.length - 1, -1);
      if (last >= 0) setActiveIndex(last);
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      if (!open) {
        setOpen(true);
      } else if (options[activeIndex]) {
        commit(options[activeIndex]);
      }
    } else if (e.key === "Escape" && open) {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    }
  }

  const portalHost =
    typeof document !== "undefined"
      ? triggerRef.current?.closest("dialog") || document.body
      : null;

  return (
    <span className={["ui-select", className].filter(Boolean).join(" ")}>
      {name && <input type="hidden" name={name} value={value} />}
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        disabled={disabled}
        title={selected?.title || selected?.label || placeholder}
        className={`ui-select-trigger ui-select-${variant}`}
        onClick={() => {
          if (!disabled) setOpen((v) => !v);
        }}
        onKeyDown={onTriggerKeyDown}
      >
        {icon}
        {variant !== "icon" && (
          <span className="ui-select-label">
            {selected?.label ?? placeholder}
          </span>
        )}
        {variant !== "icon" && (
          <ChevronDown size={13} className="ui-select-chevron" />
        )}
      </button>
      {open &&
        portalHost &&
        createPortal(
          <div
            ref={menuRef}
            id={listId}
            role="listbox"
            data-ui-select-menu="true"
            className="ui-select-menu"
            style={menuStyle}
          >
            {options.map((opt, idx) => {
              const isSelected = opt.value === value;
              const isActive = idx === activeIndex;
              return (
                <div key={opt.value + "::" + idx}>
                  {opt.dividerBefore && <div className="ui-select-divider" />}
                  <button
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    disabled={opt.disabled}
                    data-active={isActive ? "true" : undefined}
                    title={opt.title || opt.label}
                    className={[
                      "ui-select-option",
                      isSelected ? "selected" : "",
                      isActive ? "active" : "",
                    ]
                      .filter(Boolean)
                      .join(" ")}
                    onMouseEnter={() => {
                      if (!opt.disabled) setActiveIndex(idx);
                    }}
                    onClick={() => commit(opt)}
                  >
                    <span className="ui-select-option-label">{opt.label}</span>
                    {isSelected && (
                      <Check size={13} className="ui-select-check" />
                    )}
                  </button>
                </div>
              );
            })}
          </div>,
          portalHost,
        )}
    </span>
  );
}

export function Action({
  children,
  primary = false,
  icon,
  isLoading = false,
  isDisabled = false,
  className,
  type = "button",
  disabled,
  ...props
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> & {
  children: string;
  primary?: boolean;
  icon?: ReactNode;
  isLoading?: boolean;
  isDisabled?: boolean;
}) {
  return (
    <button
      {...props}
      type={type}
      disabled={disabled || isLoading || isDisabled}
      className={["action-btn", primary ? "primary" : "", className]
        .filter(Boolean)
        .join(" ")}
    >
      {icon}
      {isLoading ? "处理中…" : children}
    </button>
  );
}
export function Empty({ children = "暂无内容" }: { children?: ReactNode }) {
  return <div className="empty">{children}</div>;
}
export function Modal({
  title,
  close,
  children,
  wide = false,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className={wide ? "wide" : ""}
      aria-label={title}
      onCancel={close}
      onClick={(e) => {
        if (e.target === ref.current) close();
      }}
    >
      <div className="dialog-shell">
        <header className="flex items-center justify-between gap-3">
          <h2>{title}</h2>
          <button className="icon" aria-label="关闭" onClick={close}>
            <X />
          </button>
        </header>
        <div className="body">{children}</div>
      </div>
    </dialog>
  );
}
export function Form({
  children,
  save,
  submit = "保存",
  busy,
}: {
  children: ReactNode;
  save: (f: FormData) => void;
  submit?: string;
  busy: boolean;
}) {
  function send(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!busy) save(new FormData(e.currentTarget));
  }
  return (
    <form className="grid gap-3" onSubmit={send}>
      {children}
      <div className="flex justify-end">
        <Action primary type="submit" isLoading={busy}>
          {submit}
        </Action>
      </div>
    </form>
  );
}
export const field = (f: FormData, key: string) =>
  String(f.get(key) ?? "").trim();
export function Field({
  name,
  label,
  value,
  area,
  required,
  placeholder,
  type = "text",
}: {
  name: string;
  label: string;
  value?: string | number;
  area?: number;
  required?: boolean;
  placeholder?: string;
  type?: string;
}) {
  const props = { name, defaultValue: value, required, placeholder };
  return (
    <label>
      {label}
      {area ? (
        <textarea rows={area} {...props} />
      ) : (
        <input type={type} min={type === "number" ? 1 : undefined} {...props} />
      )}
    </label>
  );
}
export function Tabs({
  items,
  active,
  change,
}: {
  items: string[];
  active: string;
  change: (s: string) => void;
}) {
  return (
    <div className="tabs">
      {items.map((item) => (
        <button
          key={item}
          aria-pressed={active === item}
          onClick={() => change(item)}
        >
          {item}
        </button>
      ))}
    </div>
  );
}
export function Status({ task: t }: { task: Task }) {
  const Icon = {
    DONE: Check,
    RUNNING: LoaderCircle,
    PAUSED_INFRA: PauseCircle,
    FAILED: AlertCircle,
    ABORTED: AlertCircle,
    IN_REVIEW: Clock3,
    QUEUED: Clock3,
  }[t.status];
  return (
    <span className={"status " + t.status}>
      <Icon size={13} strokeWidth={2.5} />
      {taskStatusLabel(t)}
    </span>
  );
}
export function FaceAvatarImg({
  src,
  fallback,
}: {
  src?: string;
  fallback: string;
}) {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
  }, [src]);
  if (!src || failed) return <>{fallback}</>;
  return (
    <img
      src={src}
      alt=""
      className="d-face-img"
      draggable={false}
      onError={() => setFailed(true)}
    />
  );
}

export function Avatar({
  name,
  src,
  large = false,
}: {
  name: string;
  src?: string;
  large?: boolean;
}) {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
  }, [src]);
  const label = name.trim().slice(0, 1) || "?";
  const tone = avatarToneIndex(name);
  const showImg = Boolean(src && !failed);
  return (
    <span
      title={name}
      aria-label={name}
      className={
        `avatar avatar-t${tone}` +
        (large ? " large" : "") +
        (showImg ? " has-img" : "")
      }
    >
      {showImg ? (
        <img
          src={src}
          alt={name}
          className="avatar-img"
          draggable={false}
          onError={() => setFailed(true)}
        />
      ) : (
        label
      )}
    </span>
  );
}
