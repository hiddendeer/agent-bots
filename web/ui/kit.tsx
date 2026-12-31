import { lazy, Suspense, useEffect, useRef, type ButtonHTMLAttributes, type ReactNode, type FormEvent } from "react";
const Report = lazy(() => import("./Markdown"));
export function Markdown({ text }: { text: string }) {
  return (
    <Suspense fallback={<p>正在排版…</p>}>
      <Report text={text} />
    </Suspense>
  );
}
import {
  Inbox,
  X,
  Check,
  LoaderCircle,
  Clock3,
  PauseCircle,
  AlertCircle,
} from "lucide-react";
import { statuses, type Task } from "./data";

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
  return (
    <div className="empty">
      <Inbox size={28} />
      {children}
    </div>
  );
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
      <div>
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
    <form className="grid gap-4" onSubmit={send}>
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
      {t.status === "IN_REVIEW" && t.breakerReason
        ? "待仲裁"
        : statuses[t.status]}
    </span>
  );
}
export function Avatar({
  name,
  large = false,
}: {
  name: string;
  large?: boolean;
}) {
  const label = name.trim().slice(0, 1) || "?";
  return (
    <span
      title={name}
      aria-label={name}
      className={"avatar" + (large ? " large" : "")}
    >
      {label}
    </span>
  );
}
