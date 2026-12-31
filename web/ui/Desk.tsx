import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Activity, ArrowUp, AtSign, Check, ChevronRight, ClipboardCheck,
  FileText, Lightbulb, ListChecks, Layers, MessageCircle, PanelLeft, PanelRight,
  Paperclip, Plus, Search, Users, X, SquareTerminal, Command, Ellipsis } from "lucide-react";
import { api, modes, statuses, time, title, urlId, type Data, type Draft, type Run, type Task } from "./data";
import { DesktopDoctor } from "./DesktopDoctor";
import { Modal } from "./kit";
import { Board } from "./Tasks";
import { Lobby } from "./Lobby";
import { Team, Memory, Market, Stream } from "./Resources";

export type View = "desk" | "tasks" | "lobby" | "stream" | "team" | "memory" | "market";

const Markdown = lazy(() => import("./Markdown"));
type ThreadProps = { data: Data; run: Run; busy: boolean; open: (id: string) => void };
type Props = ThreadProps & {
  view: View;
  navigate: (view: View) => void;
  create: (draft: Draft) => void;
  children?: React.ReactNode;
};
type Room = Data["topics"][number];
const moreViews: Exclude<View, "desk" | "tasks" | "lobby">[] = ["stream", "team", "memory", "market"];
const viewTitles: Record<Exclude<View, "desk">, string> = {
  tasks: "任务中心",
  lobby: "想法大厅",
  stream: "执行动态",
  team: "AI 同事",
  memory: "团队记忆",
  market: "同事市场",
};
const searchPlaceholders: Record<View, string> = {
  desk: "搜索目标、团队",
  lobby: "搜索讨论、目标",
  tasks: "搜索任务、目标",
  stream: "搜索动态、目标",
  team: "搜索同事、目标",
  memory: "搜索记忆、目标",
  market: "搜索市场、目标",
};
const pending = (m: Room["messages"][number]) =>
  !m.linkedTaskId && !m.draftDismissed && (m.taskDraft || m.isProposal);
const project = (p: string) => p?.split(/[\\/]/).filter(Boolean).pop() || "默认项目";
const documents = (t: Task) => [
  ["产品评审", t.prdReport], ["研发计划", t.rdPlan], ["测试用例", t.qaTestcases],
  ["交付总结", t.workSummary], ["验证反馈", t.verifyFeedback || ""],
].filter(([,body],i,all) => body?.trim() && all.findIndex(d=>d[1]===body)===i);
const key = () => crypto.getRandomValues(new Uint32Array(4)).join("-");
const today = (s:string) => new Date(s).toDateString() === new Date().toDateString();
const examples = [
  ["prd-review", "评审需求，列出风险和验收标准"],
  ["rd-pipeline", "把需求拆成开发任务和测试用例"],
  ["review", "审查当前项目的改动，标出潜在问题"],
] as const;

function Thread({ task: t, data, busy, open, run, readDoc }: ThreadProps & { task: Task; readDoc: (doc: string[]) => void }) {
  const [feedback, setFeedback] = useState<string>();
  const steps = t.steps || [];
  const last = steps.at(-1);
  const tool = steps.filter(s => s.kind === "tool").at(-1);
  const bot = t.activeBotId || last?.botId || t.assignedBotId;
  const name = data.bots.find(b => b.id === bot)?.name || bot || "团队调度";
  const issue = t.error || t.breakerReason || t.pausedReason;
  const ready = t.status === "IN_REVIEW";
  const blocked = data.backendMode === "go-only" || busy;
  const arbitration = t.currentStage === "needs_arbitration";
  const docs = documents(t);
  const created = time(t.createdAt);
  const updated = time(t.updatedAt);
  const path = "tasks/" + urlId(t.taskId) + "/";
  const act = (reject: boolean) => run(async () => {
    if (reject && !feedback?.trim()) throw Error("请填写修改意见");
    await api(path + (reject ? "reject" : "approve"),
      reject ? {feedback: feedback?.trim()} : {note:"人工确认通过"});
    setFeedback(undefined);
  }, reject ? "已提交修改意见" : "验收通过");
  return <>
    <div className="d-user"><small className="d-meta">{created}</small>
      <div>{(t.requirement || title(t)).replace(/^#+\s*/gm,"").replace(/\s+/g," ").slice(0,88)}
        {(t.requirement?.length || 0)>88 && <button className="d-link" onClick={()=>readDoc(["完整目标",t.requirement!])}>…展开全文</button>}</div></div>
    <div className="d-speaker"><span className="d-face">{name.slice(0,1)}</span>
      <strong>{name}</strong>{updated !== created && <small className="d-meta">{updated}</small>}
      <em>{statuses[t.status]}</em></div>
    <div className="d-response">
      <div className="d-card">
        <button className="d-row" onClick={() => open(t.taskId)}>
          <Activity size={16}/><b>执行里程碑</b><small>{modes[t.mode]}</small><ChevronRight size={15}/></button>
        {t.mode === "rd-pipeline" && <div className="d-steps">
          {["产品","研发","测试"].map((s,i) => <span key={s} className={[t.prdReport,t.rdPlan,t.qaTestcases][i] ? "complete" : ""}>{i+1}　{s}</span>)}</div>}
        {!steps.length && <p>{statuses[t.status]}</p>}
        {steps.length > 0 && <details><summary>{arbitration ? "等待人工仲裁" : last?.title} · {steps.length} 条记录</summary>
          {steps.map(s => <p key={s.id}>{time(s.ts)} · {s.botId} {s.title} · {s.status}<br/>{s.detail}</p>)}</details>}
        {t.status !== "DONE" && <div className="d-log">
          <div><SquareTerminal size={14}/> {tool ? [tool.title,tool.detail,tool.status].filter(Boolean).join(" · ") : "暂无命令记录"}</div>
          <p>卡点　{issue || (ready ? "等待你的验收" : "暂无上报")}</p>
          <p>下一步　{arbitration ? "检查能力匹配和执行记录，决定如何处理" : ready ? "核对产物，确认通过或提出修改" : issue ? "查看执行记录，排除问题后重试" : t.status === "ABORTED" ? "已中止，可查看详情" : "等待同事回传下一条进展"}</p>
        </div>}
      </div>
      {t.teamMessages?.map((m,i) => <div key={i} className="d-reply"><strong>{m.fromBotName}</strong> <small className="d-meta">{time(m.ts)}</small><Suspense fallback={<p>{m.content || m.message}</p>}><Markdown text={m.content || m.message || ""}/></Suspense></div>)}
      {t.streamPreview && t.status === "RUNNING" && <div className="d-reply"><Suspense fallback={<p>{t.streamPreview}</p>}><Markdown text={t.streamPreview}/></Suspense></div>}
      {docs.length > 0 && <div className="d-files">{docs.map(d =>
        <button key={d[0]} onClick={() => readDoc(d)}><FileText size={15}/><strong>{d[0]}</strong><small>Markdown · {d[1].length} 字</small><ChevronRight size={14}/></button>)}</div>}
      {!docs.length && !ready && <button className="d-link" onClick={() => open(t.taskId)}>查看任务与产物目录</button>}
      {ready && <div className="d-card decision">
        <b>{arbitration ? "需要你的决定" : "交付验收"}</b>
        {arbitration && <p>任务已暂停。通过会直接结束任务，打回可要求重新执行</p>}
        {!!t.acceptanceCriteria?.length && <details><summary>验收标准</summary>{t.acceptanceCriteria.join("\n")}</details>}
        {feedback !== undefined && <textarea aria-label="修改意见" placeholder="说明需要修改的地方" value={feedback} onChange={e=>setFeedback(e.target.value)}/>}
        <div className="d-actions">
          {feedback === undefined ? <><button className="d-primary" disabled={blocked} onClick={()=>act(false)}><Check size={15}/>验收通过</button><button disabled={blocked} onClick={()=>setFeedback("")}>提出修改</button></> :
          <><button disabled={blocked || !feedback.trim()} onClick={()=>act(true)}>打回重做</button><button onClick={()=>setFeedback(undefined)}>取消</button></>}
        </div>
      </div>}
    </div>
  </>;
}

export function Desk(props: Props) {
  const {data, busy, run, open, view, navigate, create} = props;
  const {tasks, topics, bots} = data;
  const enabled = bots.filter(b=>b.enabled);
  const running = tasks.filter(t=>["RUNNING","QUEUED","PAUSED_INFRA"].includes(t.status));
  const reviews = tasks.filter(t=>t.status==="IN_REVIEW").sort((a,b)=>Number(!!a.breakerReason)-Number(!!b.breakerReason));
  const proposals = topics.filter(r=>r.messages?.some(pending));
  const topReviews = reviews.slice(0,3);
  const topProposals = proposals.slice(0,Math.max(0,3-topReviews.length));
  const restReviews = reviews.slice(topReviews.length);
  const restProposals = proposals.slice(topProposals.length);
  const count = reviews.length + topics.reduce((n,r)=>n+(r.messages?.filter(pending).length || 0),0);
  const [selected, select] = useState<string>();
  const [panel, show] = useState("");
  const [query, search] = useState("");
  const [folder, filter] = useState("");
  const [options, setOptions] = useState(false);
  const tools = useRef<HTMLDivElement>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const more = useRef<HTMLDivElement>(null);
  const [text, edit] = useState("");
  const [mode, choose] = useState("team-collab");
  const [bot, assign] = useState("");
  const [engine, engineSet] = useState("");
  const [file, attach] = useState<{name:string;body:string}>();
  const [error, warn] = useState("");
  const [cli, showCli] = useState(false);
  const [doc, readDoc] = useState<string[]>();
  const [reading, loading] = useState(false);
  const request = useRef({body:"",id:""});
  const input = useRef<HTMLTextAreaElement>(null);
  const feed = useRef<HTMLDivElement>(null);
  const active = selected ?? (running[0] || reviews[0] || tasks[0])?.taskId;
  useEffect(()=>{
    if (active && selected===undefined) select(active);
  },[active,selected]);
  const task = tasks.find(t=>t.taskId===active);
  const room = topics.find(r=>r.id===active);
  const projects = [...new Set(tasks.map(t=>t.workspaceDir).filter(Boolean))];
  const lowerQuery = query.trim().toLowerCase();
  const match = (s:string) => s.toLowerCase().includes(lowerQuery);
  const visible = tasks.filter(t=>(!folder || t.workspaceDir===folder) && match([title(t),t.taskId,t.requirement].join(" ")));
  const teams = topics.filter(r=>r.id!=="topic-welcome" || r.messages.some(m=>m.role!=="system"));
  const rooms = teams.filter(r=>match(r.title));
  const recent = tasks.filter(t=>today(t.updatedAt) && !running.some(r=>r.taskId===t.taskId)).slice(0,5);
  const offline = !!data.failure || data.sync==="正在重连";
  const person = enabled.find(b=>b.id===bot);
  const mentions = enabled.filter(b=>b.id===bot || text.includes("@"+b.name));
  const chat = !!room || mentions.length>0;
  const engines = [...new Set(enabled.map(b=>b.backend?.type || "pi-sdk"))];
  const readOnly = data.backendMode==="go-only";
  const heading = task ? title(task) : room?.title || "新建目标";
  const isDesk = view === "desk";
  const isMoreActive = moreViews.includes(view as Exclude<View, "desk" | "tasks" | "lobby">);
  const subCommon = { data, run, busy, query: lowerQuery, open };
  function visit(id:string) {
    if (view !== "desk") navigate("desk");
    select(id); show(""); warn(""); assign(""); engineSet("");
    if (!id) requestAnimationFrame(()=>input.current?.focus());
  }
  function decide(id:string) {
    visit(id);
    requestAnimationFrame(()=>requestAnimationFrame(()=>feed.current?.querySelector(".decision")?.scrollIntoView({block:"center"})));
  }
  useEffect(()=>{
    search("");
    setMoreOpen(false);
    setOptions(false);
    readDoc(undefined);
  },[view]);
  useEffect(()=>{
    if (isDesk && feed.current) feed.current.scrollTop = room ? feed.current.scrollHeight : 0;
  },[active,room?.messages.length,isDesk]);
  useEffect(()=>{
    const onKey = (e:KeyboardEvent)=>{
      if (document.querySelector("dialog[open]")) return;
      if (e.key==="Escape") {
        show(""); setOptions(false); setMoreOpen(false);
        if (document.activeElement?.id==="desk-search") search("");
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase()==="k") {
        e.preventDefault();
        if (window.innerWidth <= 800) {
          show("left");
          requestAnimationFrame(()=>document.getElementById("desk-search")?.focus());
        } else {
          document.getElementById("desk-search")?.focus();
        }
      }
    };
    function outside(e:PointerEvent | MouseEvent) {
      if (!tools.current?.contains(e.target as Node)) setOptions(false);
      if (!more.current?.contains(e.target as Node)) setMoreOpen(false);
    }
    window.addEventListener("keydown",onKey);
    window.addEventListener("pointerdown",outside);
    window.addEventListener("mousedown",outside);
    return ()=>{
      window.removeEventListener("keydown",onKey);
      window.removeEventListener("pointerdown",outside);
      window.removeEventListener("mousedown",outside);
    };
  },[]);
  async function add(f?:File) {
    if (!f) return;
    attach(undefined); warn("");
    if (!f.size || f.size>32768 || !/\.(txt|md|csv|json|log|diff)$/i.test(f.name)) {
      warn("请选择非空文本附件，最多 32 KB"); return;
    }
    loading(true);
    try {
      const body = new TextDecoder("utf-8",{fatal:true}).decode(await f.arrayBuffer());
      if (!body.trim() || /[\x00-\x08\x0e-\x1f]/.test(body)) throw Error();
      attach({name:f.name,body});
    } catch { warn("附件必须为有效 UTF-8 文本"); }
    finally { loading(false); }
  }
  function send() {
    if (!text.trim() || busy || reading || readOnly || !data.ready || offline) return;
    const requirement = text.trim() + (file ? "\n\n附件 "+file.name+"\n"+file.body : "");
    const dispatch = chat;
    const body = dispatch ? {topicId:room?.id,content:requirement,mentionedBotIds:mentions.map(b=>b.id)} :
      {requirement,title:text.trim().split("\n")[0].slice(0,48),mode,requireReview:true,cwd:folder || undefined};
    const serial = JSON.stringify(body);
    if (serial!==request.current.body) request.current={body:serial,id:key()};
    void run(async()=>{
      if (dispatch) {
        const r=await api<{topic:Room}>("lobby/messages",body);
        visit(r.topic.id);
      } else {
        const r=await api<{task:Task}>("tasks",{...body,idempotencyKey:request.current.id});
        visit(r.task.taskId);
      }
      edit(""); attach(undefined); request.current={body:"",id:""};
    },dispatch ? "消息已发送" : "目标已创建");
  }
  const goReview = ()=>decide(reviews[0]?.taskId || proposals[0]?.id || "");
  return <div className={"desk" + (!isDesk ? " subview" : "") + (panel ? " " + panel : "")}>
    {panel && <button aria-label="收起面板" className="d-cover" onClick={()=>show("")}/>}
    <div className="d-left">
      <label className="d-search"><Search/><input id="desk-search" aria-label="搜索" placeholder={searchPlaceholders[view]} value={query} onChange={e=>search(e.target.value)}/>{query ? <button type="button" className="d-clear" aria-label="清除搜索" onClick={()=>search("")}><X size={13}/></button> : <small>Ctrl K</small>}</label>
      <button className="d-new" onClick={()=>visit("")}><Plus/>新建目标</button>
      <div className="d-scroll">
        <button type="button" className={isDesk?"on":""} aria-current={isDesk?"page":undefined} onClick={()=>{filter("");search("");visit((running[0] || reviews[0] || tasks[0])?.taskId || "")}}><Layers/>主工作区</button>
        <a href="#lobby" className={view==="lobby"?"on":""} aria-current={view==="lobby"?"page":undefined} onClick={e=>{e.preventDefault();show("");navigate("lobby")}}><Lightbulb/>想法大厅</a>
        <a href="#tasks" className={view==="tasks"?"on":""} aria-current={view==="tasks"?"page":undefined} onClick={e=>{e.preventDefault();show("");navigate("tasks")}}><ListChecks/>任务中心{data.ready && tasks.length>0 && <i>{tasks.length}</i>}</a>
        <button onClick={goReview} disabled={!count}><ClipboardCheck/>待我审批{count>0 && <i>{count}</i>}</button>
        <details className="d-group" open={!teams.length || !!query || (isDesk && !!room)}>
          <summary><Users/>团队<ChevronRight/></summary>
          {!teams.length && <a href="#lobby" title="前往想法大厅，新建讨论并点名同事" onClick={e=>{e.preventDefault();show("");navigate("lobby")}}><Plus/>组建团队</a>}
          {rooms.map(r=>{
            const members = [...new Set(r.messages.filter(m=>m.role==="bot").map(m=>m.authorName))];
            const linked = new Set(r.messages.map(m=>m.linkedTaskId).filter(Boolean));
            const paths = [...new Set(tasks.filter(t=>linked.has(t.taskId) && t.workspaceDir).map(t=>project(t.workspaceDir)))];
            const summary = [members.join("、") || "暂无参与成员", "项目 · "+(paths.join("、") || "未关联")];
            return <button key={r.id} className={isDesk && active===r.id?"on":""} onClick={()=>visit(r.id)} title={[r.title,...summary].join("\n")}>
              <span>{r.title}</span>
              {summary.map(line=><small key={line}>{line}</small>)}
              <small title="仅表示当前工作台连接状态">● 工作环境 · {offline?"连接异常":!data.ready?"连接中":readOnly?"只读快照":"工作台已连接"}</small>
            </button>
          })}
        </details>
        <h4>目标与侧聊
          {projects.length>0 && <select aria-label="筛选项目及新目标工作目录" title={folder || "筛选项目及新目标工作目录"} value={folder} onChange={e=>{
            const path=e.target.value;
            filter(path); visit(tasks.find(t=>!path || t.workspaceDir===path)?.taskId || "");
          }}>
            <option value="">全部项目</option>
            {projects.map(p=><option key={p} value={p}>{project(p)}</option>)}
          </select>}
        </h4>
        {visible.map(t=><button key={t.taskId} title={title(t)} className={"d-target "+(isDesk && active===t.taskId?"on":"")} onClick={()=>visit(t.taskId)}><MessageCircle/><span>{title(t)}</span><small>{t.workspaceDir ? project(t.workspaceDir) : statuses[t.status]}</small></button>)}
        {data.ready && query && !visible.length && !rooms.length && <small>没有匹配的结果</small>}
      </div>
      <div className="d-more" ref={more}>
        <button type="button" className={"d-more-trigger"+(isMoreActive?" on":"")} onClick={()=>setMoreOpen(v=>!v)} aria-haspopup="menu" aria-expanded={moreOpen}><Command/>更多工作台</button>
        {moreOpen && <div className="d-more-menu" role="menu">
          {moreViews.map(r=><a key={r} role="menuitem" href={"#"+r} className={view===r?"on":""} aria-current={view===r?"page":undefined} onClick={e=>{e.preventDefault();setMoreOpen(false);show("");navigate(r)}}>{viewTitles[r]}</a>)}
          <button type="button" role="menuitem" onClick={()=>{setMoreOpen(false);showCli(true)}}><SquareTerminal/>诊断与 CLI 状态</button>
        </div>}
      </div>
    </div>
    <div className="d-center">
      {isDesk ? <>
        <div className="d-top">
          <button className="d-menu" aria-label="导航" onClick={()=>show("left")}><PanelLeft/></button>
          <strong>{heading}</strong>
          {task && <button className="d-link" onClick={()=>open(task.taskId)}><FileText/>产物与详情</button>}
          <button className="d-info" aria-label="团队状态" onClick={()=>show("right")}><PanelRight/></button>
        </div>
        <div className="d-feed" ref={feed}><div className="d-inner">
          {data.ready && task && <Thread data={data} run={run} busy={busy} open={open} readDoc={readDoc} task={task} key={task.taskId}/>}
          {data.ready && room && room.messages.map(m=><div key={m.id} className={m.role==="user"?"d-user":"d-reply"}>
            <small className="d-meta">{m.role==="user" ? time(m.ts) : `${m.authorName}　${time(m.ts)}`}</small><Suspense fallback={<div>{m.content}</div>}><Markdown text={m.content || ""}/></Suspense>
            {m.linkedTaskId && <button className="d-link" onClick={()=>visit(m.linkedTaskId!)}>查看关联目标</button>}
            {pending(m) && <div className="d-card decision"><strong>{m.taskDraft?.title || m.proposedTitle || "待确认提案"}</strong>
              <div className="d-actions"><button className="d-primary" disabled={busy || readOnly} onClick={()=>run(async()=>{
                const r=await api<{task:Task}>("tasks",{...m.taskDraft,requirement:m.taskDraft?.requirement || m.content,
                  title:m.taskDraft?.title || m.proposedTitle,mode:m.taskDraft?.mode || m.suggestedMode || "team-collab",
                  requiredTags:m.taskDraft?.requiredTags || m.proposedTags,sourceLobby:{topicId:room.id,messageId:m.id},idempotencyKey:"lobby:"+room.id+":"+m.id});
                visit(r.task.taskId);
              })}>确认建单</button>
              <button disabled={busy || readOnly} onClick={()=>run(()=>api("lobby/messages/"+urlId(room.id)+"/"+urlId(m.id)+"/dismiss",{}))}>忽略</button></div></div>}
          </div>)}
          {(!data.ready || (!task && !room)) && <div className="d-empty">
            <h1>写下目标，或 @ 一位同事开始讨论</h1>
            {examples.map(([id,s])=><button key={id} disabled={busy} onClick={()=>{
              if (text.trim() && !examples.some(([,v])=>v===text) && !confirm("用示例替换当前草稿？")) return;
              visit(""); choose(id); edit(s); input.current?.focus();
            }}>{s}<ChevronRight/></button>)}
          </div>}
        </div></div>
        <div className="d-pad"><div className="d-inner">
          {offline && <div className="d-offline" role="alert">
            {data.failure==="请求失败 502" ? "工作台暂时未连接" : data.failure || "正在恢复连接"}
            <button onClick={data.reconnect}>重新连接</button>
          </div>}
          {readOnly && <p>Go 只读快照 · 请切换混合模式后发送或审批</p>}
          {error && <p role="alert">{error}</p>}
          {file && <button onClick={()=>attach(undefined)}>{file.name} · 正文随消息发送<X/></button>}
          {person && <button onClick={()=>assign("")}>@{person.name} · 发送到{room?.title || topics[0]?.title || "新讨论"} <X/></button>}
          <div className="d-box">
            <textarea ref={input} disabled={busy} value={text} onChange={e=>edit(e.target.value)}
              placeholder={room || person ? "给同事发消息…" : "描述新目标，或 @ 同事发起讨论"}
              onKeyDown={e=>{if(e.key==="Enter"&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault();send()}}}/>
            <div className="d-tools" ref={tools}>
              <label title="添加文本附件，最多 32 KB"><Paperclip/><input type="file" aria-label="文本附件" disabled={readOnly || !data.ready || reading || busy} accept=".txt,.md,.csv,.json,.log,.diff" onChange={e=>{void add(e.target.files?.[0]);e.target.value=""}}/></label>
              <label className="d-mention" title="点名 Bot"><AtSign/><select aria-label="点名 Bot" disabled={!enabled.length || readOnly} value={bot} onChange={e=>assign(e.target.value)}>
                <option value="">自动</option>{enabled.filter(b=>!engine || (b.backend?.type || "pi-sdk")===engine).map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
              <button aria-label="更多发送选项" aria-expanded={options} title="更多发送选项" onClick={()=>setOptions(!options)}><Ellipsis/></button>
              {options && <div className="d-options">
                <label>引擎<select aria-label="引擎筛选" title="按已配置引擎筛选同事" value={engine} onChange={e=>{engineSet(e.target.value);assign(enabled.find(b=>(b.backend?.type || "pi-sdk")===e.target.value)?.id || "")}}><option value="">全部引擎</option>{engines.map(s=><option key={s}>{s}</option>)}</select></label>
                {!chat && <label>任务模式<select aria-label="任务模式" value={mode} onChange={e=>choose(e.target.value)}>{Object.entries(modes).map(([id,s])=><option value={id} key={id}>{s}</option>)}</select></label>}
                <button onClick={()=>{setOptions(false);showCli(true)}}><SquareTerminal/>等价 CLI 命令</button>
              </div>}
              <button className="d-send" aria-label="发送" disabled={!text.trim() || reading || busy || readOnly || !data.ready || offline} onClick={send}><ArrowUp/></button>
            </div>
          </div>
          {!readOnly && !offline && (text || busy) && <small>{busy?"正在提交，请稍候":chat?"发送至 "+(room?.title || topics[0]?.title || "新讨论"):modes[mode as keyof typeof modes]+(folder?" · "+project(folder):"")}　·　Enter 发送，Shift + Enter 换行</small>}
        </div></div>
      </> : <div className={"d-subview" + (view==="lobby" ? " d-subview-lobby" : "")} key={view}>
        <div className="d-subtop">
          <button className="d-menu" aria-label="导航" onClick={()=>show("left")}><PanelLeft/></button>
          <strong>{viewTitles[view]}</strong>
        </div>
        {data.health && data.health.status !== "healthy" && (
          <p className="warning">{data.health.bannerText || "模型通道不稳定，正在自动恢复。"}</p>
        )}
        {data.sync === "正在重连" && (
          <p className="warning">与工作台服务的连接已中断，正在自动重连。</p>
        )}
        {data.failure ? (
          <p className="warning" role="alert">
            {data.failure} <button className="link" onClick={data.reconnect}>重新连接</button>
          </p>
        ) : !data.ready && data.sync !== "正在重连" && (
          <p role="status">正在读取工作台数据…</p>
        )}
        {data.ready && <>
          {readOnly && (
            <p className="warning" role="status">
              纯 Go 模式 · 当前显示只读快照。可运行本机检测，编辑任务请切换到混合模式。{" "}
              <button type="button" className="link" onClick={()=>showCli(true)}>本机诊断</button>
            </p>
          )}
          {view === "tasks" && <Board {...subCommon} create={() => create({})} />}
          {view === "lobby" && <Lobby {...subCommon} create={create} />}
          {view === "stream" && <Stream {...subCommon} />}
          {view === "team" && <Team {...subCommon} />}
          {view === "memory" && <Memory {...subCommon} />}
          {view === "market" && <Market {...subCommon} />}
        </>}
      </div>}
    </div>
    {isDesk && <div className="d-right">
      <div className="d-row"><strong>工作区动态</strong><small>{data.sync}</small></div>
      {data.ready && <DesktopDoctor compact/>}
      {count>0 && <h4><ClipboardCheck/>等我决定 <i>{count}</i></h4>}
      {topReviews.map(t=><button className="d-pick" key={t.taskId} onClick={()=>decide(t.taskId)}><span>{title(t)}</span><ChevronRight/></button>)}
      {topProposals.map(r=><button className="d-pick" key={r.id} onClick={()=>decide(r.id)}><span>{r.title}</span><small>{r.messages.filter(pending).length} 提案</small></button>)}
      {(restReviews.length + restProposals.length)>0 && <details className="d-more-decisions"><summary>查看全部 {count} 项<ChevronRight/></summary>
        {restReviews.map(t=><button className="d-pick" key={t.taskId} onClick={()=>decide(t.taskId)}><span>{title(t)}</span><ChevronRight/></button>)}
        {restProposals.map(r=><button className="d-pick" key={r.id} onClick={()=>decide(r.id)}><span>{r.title}</span><small>{r.messages.filter(pending).length} 提案</small></button>)}
      </details>}
      {enabled.length>0 && <details className="d-members"><summary><Users/>团队状态 <small>{enabled.length} 位 · {running.length ? `${running.length} 执行中` : "全部空闲"}</small></summary>
        <div className="d-member-list">
          {enabled.map(b=>{
            const work=running.find(t=>(t.activeBotId || t.assignedBotId)===b.id);
            return <button key={b.id} className="d-bot" title={work?.currentStage || b.description} onClick={()=>{if(work)visit(work.taskId);else{assign(b.id);engineSet("");show("");if(view!=="desk")navigate("desk");requestAnimationFrame(()=>input.current?.focus())}}}>
              <span className="d-face">{b.name.slice(0,1)}</span><span>{b.name}</span><small>{work?statuses[work.status]:"空闲"}</small></button>;
          })}
        </div>
      </details>}
      {(running.length>0 || recent.length>0) && <details className="d-activity"><summary><Activity/>今日活动 <small>{running.length + recent.length}</small></summary>
        {running.map(t=><button key={t.taskId} className="d-pick" onClick={()=>visit(t.taskId)}><span>{title(t)}</span><small>{statuses[t.status]}</small></button>)}
        {recent.map(t=><button key={t.taskId} className="d-pick" onClick={()=>visit(t.taskId)}><small>{time(t.updatedAt).slice(-5)}</small><span>{title(t)}</span></button>)}
      </details>}
    </div>}
    {props.children}
    {doc && <Modal title={doc[0]} wide close={()=>readDoc(undefined)}><Suspense fallback="读取中"><Markdown text={doc[1]}/></Suspense></Modal>}
    {cli && <Modal title="诊断与 CLI 状态" wide close={()=>showCli(false)}>
      <div className="d-diag-summary">
        <span>模式：{data.backendMode || "默认"}</span>
        <span>连接：{data.sync}</span>
        <span>通道：{data.health?.status || "未知"}</span>
      </div>
      <DesktopDoctor />
      <p>同一工作台接口的 curl 模板。使用本机已授权配置，替换端口和请求文件。写入命令会实际执行操作。</p>
      <pre className="d-cli">{[
        "abp doctor --json",
        "abp run --engine agy-acp --probe init --mode readonly --timeout 30 --json",
        ...["tasks","lobby/messages",...(room ? room.messages.filter(pending).map(m=>"lobby/messages/"+urlId(room.id)+"/"+urlId(m.id)+"/dismiss") : []),
          ...(task?.status==="IN_REVIEW" ? ["approve","reject"].map(a=>"tasks/"+urlId(task.taskId)+"/"+a) : [])
        ].map(path=>"curl --config local.conf --json @request.json "+location.origin+"/api/"+path),
        ...(task ? ["curl --config local.conf "+location.origin+"/api/tasks/"+urlId(task.taskId)] : [])
      ].join("\n\n")}</pre>
      <p>建单填写 requirement、mode、idempotencyKey。提案建单另填 sourceLobby，团队消息填写 content，验收通过填写 note，打回填写 feedback。</p>
    </Modal>}
  </div>;
}
