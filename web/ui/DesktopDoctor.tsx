import { useEffect, useState } from "react";
import { Activity, CircleCheck, CircleX, RefreshCw } from "lucide-react";
import type {
  runAbpDoctor,
  runAbpReadonlyProbe,
} from "../../src/mcp/abp-bridge";
import { Action, Modal } from "./kit";
import { api, checkResponse } from "./data";

type Report = Awaited<ReturnType<typeof runAbpDoctor>>;
type Probe = Awaited<ReturnType<typeof runAbpReadonlyProbe>>;

export function DesktopDoctor({
  compact = false,
  hideWhenHealthy = false,
}: {
  compact?: boolean;
  hideWhenHealthy?: boolean;
}) {
  const [expanded, expand] = useState(false);
  const [report, setReport] = useState<Report>();
  const [error, setError] = useState("");
  const [attempt, refresh] = useState(0);
  const [visible, show] = useState(false);
  const [result, setResult] = useState<Probe>();
  const [probing, setProbing] = useState(false);
  const [failed, setFailed] = useState("");
  async function checkEngine() {
    setProbing(true);
    setFailed("");
    setResult(undefined);
    try {
      setResult(
        await api<Probe>("abp/probe", {
          engine: "agy-acp",
          probe: "init",
          timeout: 30,
        }),
      );
    } catch (e) {
      setFailed(e instanceof Error && e.name === "Error" ? e.message : "无法连接检测服务。");
    } finally {
      setProbing(false);
    }
  }
  const loading = !report && !error;

  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    async function check() {
      try {
        const response = await fetch("/api/abp/doctor", {
          signal: controller.signal,
          cache: "no-store",
        });
        await checkResponse(response);
        const data: Report = await response.json();
        if (!data.doctor || !Array.isArray(data.summaryCards)) throw Error();
        if (!controller.signal.aborted) setReport(data);
      } catch (e) {
        setError(e instanceof Error && e.name === "Error" && e.message || "无法读取本机状态，请运行 abp doctor --json 检查后重试。");
      } finally {
        clearTimeout(timer);
      }
    }
    void check();
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [attempt]);

  const checks = report?.summaryCards ?? [];
  const hasRequiredIssue =
    !!error ||
    (!!report &&
      (!report.doctor?.summary?.ready ||
        checks.some((c) => c.required && !c.available)));
  if (compact && hideWhenHealthy && !hasRequiredIssue) return null;
  return (
    <section className={"doctor" + (compact ? " compact" : "") +
      (compact && !expanded && !error && report?.doctor?.summary?.ready && checks.every(c => c.available) ? " folded" : "")} aria-label="本机环境">
      <div className="doctor-title" data-issue={hasRequiredIssue || checks.some(c=>!c.available)}>
        <Activity size={17} />
        {compact ? <button onClick={() => expand(!expanded)} title="展开或收起环境详情">Doctor</button> : <strong>Doctor</strong>}
        <small role="status">
          {loading
            ? "检测中…"
            : error
              ? "检测失败"
              : report?.doctor?.summary?.ready
                ? "必需项就绪"
                : "有待修复项"}
        </small>
      </div>
      {error ? (
        <span className="doctor-error">
          {error}
        </span>
      ) : (
        <ul>
          {checks.map(({ id, label, available, version, required, fix }) => {
            const status = available ? "可用" : "未就绪";
            const Icon = available ? CircleCheck : CircleX;
            return (
              <li
                key={id}
                title={
                  label +
                  " · " +
                  status +
                  (!required ? "（可选）" : "") +
                  (fix ? " · " + fix : "")
                }
              >
                <Icon
                  size={14}
                  color={available ? "#108267" : "#bc5817"}
                  aria-label={status}
                />
                <span>
                  {label}
                  <small>{available ? version || status : status}</small>
                  {compact && !available && fix && <small>{fix}</small>}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      <button
        className="icon"
        disabled={loading}
        aria-label="刷新本机环境"
        title="abp doctor --json"
        onClick={() => {
          setReport(undefined);
          setError("");
          refresh(attempt + 1);
        }}
      >
        <RefreshCw size={15} className={loading ? "animate-spin" : ""} />
      </button>
      <button className="link whitespace-nowrap" onClick={() => show(true)}>
        只读检测
      </button>
      {visible && (
        <Modal title="Antigravity ACP 只读检测" close={() => show(false)}>
          <p>
            通过 abp daemon 验证引擎初始化和只读会话创建，不提交模型提示词。
          </p>
          <p>
            <code>
              abp run --engine agy-acp --probe init --mode readonly --timeout 30
              --json
            </code>
          </p>
          {result && (
            <p role="status">
              {result.ok ? "检测通过" : "检测未通过"} · 退出码 {result.exitCode}{" "}
              · {result.durationMs} ms
              {result.result?.taskId
                ? " · 任务 " + String(result.result.taskId)
                : ""}
              {result.result?.state ? " · " + String(result.result.state) : ""}
            </p>
          )}
          {failed && <p className="warning" role="alert">{failed}</p>}
          {result && !result.ok && (
            <p className="warning">
              请检查 abp daemon 是否运行，并确认 Antigravity ACP 已就绪。可用
              abp doctor --json 复查。
            </p>
          )}
          <div className="actions">
            <Action primary isLoading={probing} onClick={checkEngine}>
              执行只读检测
            </Action>
          </div>
        </Modal>
      )}
    </section>
  );
}
