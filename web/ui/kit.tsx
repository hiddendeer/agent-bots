import { Button, type ButtonProps } from "@astryxdesign/core";
import { lazy, Suspense } from "react";
const Report = lazy(() => import("./Markdown"));
export function Markdown({ text }: { text: string }) {
  return (
    <Suspense fallback={<p>正在排版…</p>}>
      <Report text={text} />
    </Suspense>
  );
}
import { useEffect, useRef, type ReactNode, type FormEvent } from "react";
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
  ...props
}: Omit<ButtonProps, "label" | "children"> & {
  children: string;
  primary?: boolean;
}) {
  return (
    <Button
      variant={primary ? "primary" : "secondary"}
      label={children}
      type="button"
      {...props}
    />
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
  const seed = Array.from(name).reduce((v, c) => v + c.charCodeAt(0), 0);
  const colors = [
    "#7663d8",
    "#348bc8",
    "#209780",
    "#d07641",
    "#5371d6",
    "#c36087",
  ];
  return (
    <span
      title={name}
      className={"avatar " + (large ? "large" : "")}
      style={{ color: colors[seed % 6] }}
    >
      <svg viewBox="0 0 40 40" aria-hidden="true">
        <path d="M5 43Q6 28 20 28T35 43" fill="currentColor" />
        <rect x="16" y="23" width="8" height="10" rx="4" fill="#efb387" />
        <path
          d={
            seed % 2
              ? "M8 26Q5 4 20 5Q34 5 32 27L26 29H12Z"
              : "M9 21Q4 5 19 5Q34 4 31 21Z"
          }
          fill="#302f44"
        />
        <rect x="11" y="8" width="18" height="20" rx="9" fill="#ffd3ae" />
        <path
          d={
            seed % 3
              ? "M10 16Q7 5 20 5Q32 5 30 17L23 11Q20 15 10 16"
              : "M10 16Q7 5 20 5Q32 5 30 16L25 15L23 11L22 15Z"
          }
          fill="#302f44"
        />
        <path
          d="M16 18v1m8-1v1"
          stroke="#302f44"
          strokeWidth="2"
          strokeLinecap="round"
        />
        <path
          d="M18 23q2 2 4 0"
          fill="none"
          stroke="#a35849"
          strokeLinecap="round"
        />
        {seed % 3 === 1 && (
          <path
            d="M12 17h7v4h-7zM21 17h7v4h-7zM19 18h2"
            fill="none"
            stroke="#302f44"
          />
        )}
      </svg>
    </span>
  );
}
