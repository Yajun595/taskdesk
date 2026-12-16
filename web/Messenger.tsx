// Settings › Messenger apps › Telegram (and the other messengers besides WhatsApp): talk to your Taskdesk agent from a messenger
// (server/channels.ts, one adapter per messenger). Three steps on one page: connect the bot (its key), link your own
// account (a one-time code you send to the bot once), and who may write. docs/channels.md.
import { useCallback, useEffect, useRef, useState } from "react";
import { api, type ChannelId, type ChannelStatus } from "./api.ts";
import { SetAdvanced, SetFoot, SetGroup, SetRow, SetTitle } from "./Settings.tsx";
import { Notice, Button, Badge, Shimmer, SkeletonRows } from "./ui.tsx";
import { Input } from "./components/ui/input.tsx";
import { t, tNodes, useT, useTN } from "./i18n.ts";
import { useConfirm } from "./ConfirmDialog.tsx";

/** What differs per messenger: the words, the key field and the steps to get it. */
type Spec = {
  label: string;
  intro: string;
  /** The key fields of step 1 (the bot token; Slack has two; Email: address, app password and optional servers). */
  keys: { name: string; label: string; placeholder: string; text?: boolean; optional?: boolean; tip?: string }[];
  /** How to get the keys, one step per line (`manifest`: the server's link that creates the app, Slack). */
  keySteps: (st: ChannelStatus) => React.ReactNode[];
  /** What the link step asks: "tap Start" (a link that sends the code) or "send it the code" (Slack). */
  linkTaps: boolean;
  /** The commands as the person types them in this messenger (a function: translated when shown). */
  commands: () => React.ReactNode;
  /** The account Taskdesk writes as, for the "Connected as" row. */
  botWord: (bot: string) => string;
  /** One allowed sender as shown, and the hint for adding one by hand. */
  idWord: string;
  idPlaceholder: string;
  /** The titles of step 1 and of the connected row ("Connect a bot" / "Bot"). */
  connectTitle: string;
  botTitle: string;
  /** A step before sending the code (Discord: add the bot to one of your servers first). */
  linkFirst?: (st: ChannelStatus) => React.ReactNode;
  /** What the person can send (default: voice notes, photos, files, buttons). */
  points?: string;
  /** The link step's first line, when it is not "open the bot and send the code" (Email: a mail with the code). */
  linkStep?: (st: ChannelStatus) => React.ReactNode;
  /** The key's word in the Privacy text (default token/tokens). */
  secretWord?: string;
  /** Email: "address" and "mail" instead of "account" and "chat". */
  email?: boolean;
};

export const MESSENGERS: Partial<Record<ChannelId, Spec>> = {
  // The English words stay here; MessengerPage translates them as it shows them (tr), so a language change shows at once.
  telegram: {
    label: "Telegram",
    intro: "Talk to your personal assistant from Telegram. You make a Telegram bot of your own (free, one minute with @BotFather), connect it here, and link your Telegram account to it. The assistant answers there, with the same access as your chats.",
    keys: [{ name: "token", label: "Bot token", placeholder: "123456789:AA…" }], // i18n-ignore: tr() at render
    linkTaps: true,
    commands: () => tNodes("{new} starts a fresh chat, {stop} stops the agent, {help} lists them", { new: <b>/new</b>, stop: <b>/stop</b>, help: <b>/help</b> }),
    keySteps: () => [
      tNodes("In Telegram, open {bot} and send {cmd}.", {
        bot: (
          <a href="https://t.me/BotFather" target="_blank" rel="noreferrer">
            @BotFather
          </a>
        ),
        cmd: <b>/newbot</b>,
      }),
      t("Give it a name and a username that ends in “bot”."),
      t("Copy the token BotFather sends and paste it here."),
    ],
    botWord: (b) => `@${b}`,
    idWord: "Telegram user ID",
    idPlaceholder: "123456789",
    connectTitle: "Connect a bot",
    botTitle: "Bot",
  },
  slack: {
    label: "Slack",
    intro: "Talk to your personal assistant in a direct message in Slack. You add a small Slack app of your own to your workspace (two minutes, from the link below), connect it here, and link your Slack account to it. The assistant answers there, with the same access as your chats.",
    keys: [
      { name: "app", label: "App-level token", placeholder: "xapp-1-…" }, // i18n-ignore: tr() at render
      { name: "bot", label: "Bot token", placeholder: "xoxb-…" }, // i18n-ignore: tr() at render
    ],
    linkTaps: false,
    commands: () =>
      tNodes("{new} starts a fresh chat, {stop} stops the agent, {help} lists them (or {slash} …)", { new: <b>new</b>, stop: <b>stop</b>, help: <b>help</b>, slash: <b>/taskdesk new</b> }),
    keySteps: (st) => [
      tNodes("{link} in Slack: pick your workspace, then Next and Create.", {
        link: (
          <a href={st.manifest} target="_blank" rel="noreferrer" data-testid="ch-manifest">
            {t("Create the Taskdesk app")}
          </a>
        ),
      }),
      tNodes("Basic Information › App-Level Tokens › {generate}: any name, add the scope {scope}, Generate. Paste the {prefix} token below.", {
        generate: <b>Generate Token and Scopes</b>,
        scope: <span className="mono">connections:write</span>,
        prefix: <span className="mono">xapp-</span>,
      }),
      tNodes("Install App › {install} › Allow. Paste the Bot User OAuth Token ({prefix}) below.", {
        install: <b>Install to your workspace</b>,
        prefix: <span className="mono">xoxb-</span>,
      }),
    ],
    botWord: (b) => `@${b}`,
    idWord: "Slack member ID",
    idPlaceholder: "U012AB3CD",
    connectTitle: "Connect a Slack app",
    botTitle: "App",
  },
  discord: {
    label: "Discord",
    intro: "Talk to your personal assistant in a direct message in Discord. You make a Discord bot of your own (free, two minutes in Discord's developer portal), connect it here, add it to one of your servers and link your Discord account to it. The assistant answers there, with the same access as your chats.",
    keys: [{ name: "token", label: "Bot token", placeholder: "MTA…" }], // i18n-ignore: tr() at render
    linkTaps: false,
    commands: () => tNodes("{new} starts a fresh chat, {stop} stops the agent, {help} lists them", { new: <b>/new</b>, stop: <b>/stop</b>, help: <b>/help</b> }),
    keySteps: () => [
      tNodes("Open the {portal} and make a {app} (any name, e.g. Taskdesk).", {
        portal: (
          <a href="https://discord.com/developers/applications?new_application=true" target="_blank" rel="noreferrer">
            {t("Discord developer portal")}
          </a>
        ),
        app: <b>New Application</b>,
      }),
      tNodes("Bot › turn off {public}, then {reset} › Copy, and paste it below.", { public: <b>Public Bot</b>, reset: <b>Reset Token</b> }),
    ],
    linkFirst: (st) =>
      st.invite
        ? tNodes("{link} (Discord lets you write to a bot only when you share a server),", {
            link: (
              <a href={st.invite} target="_blank" rel="noreferrer" data-testid="ch-invite">
                {t("Add the bot to one of your servers")}
              </a>
            ),
          })
        : null,
    botWord: (b) => `@${b}`,
    idWord: "Discord user ID",
    idPlaceholder: "123456789012345678",
    connectTitle: "Connect a Discord bot",
    botTitle: "Bot",
  },
  lark: {
    label: "Lark",
    intro: "Talk to your personal assistant in a direct message in Lark. You make a custom app in the Lark Developer Console (two minutes), connect it here, and link your Lark account to it. The assistant answers there, with the same access as your chats.",
    keys: [
      { name: "appId", label: "App ID", placeholder: "cli_…", text: true }, // i18n-ignore: tr() at render
      { name: "appSecret", label: "App Secret", placeholder: "…" }, // i18n-ignore: tr() at render
    ],
    linkTaps: false,
    commands: () => tNodes("{new} starts a fresh chat, {stop} stops the agent, {help} lists them", { new: <b>/new</b>, stop: <b>/stop</b>, help: <b>/help</b> }),
    keySteps: () => [
      tNodes("Open the {portal} and create a {app} (any name, e.g. Taskdesk).", {
        portal: (
          <a href="https://open.larksuite.com/app" target="_blank" rel="noreferrer">
            {t("Lark Developer Console")}
          </a>
        ),
        app: <b>Custom App</b>, // i18n-ignore: Lark UI term
      }),
      tNodes("Add Features › {bot}, then Permissions & Scopes: enable {scopes} (and {contact} for names).", {
        bot: <b>Bot</b>, // i18n-ignore: Lark UI term
        scopes: <span className="mono">im:message, im:message:send_as_bot, im:message.p2p_msg:readonly, im:resource</span>,
        contact: <span className="mono">contact:user.base:readonly</span>,
      }),
      tNodes("Credentials & Basic Info: copy {appId} and {appSecret}, paste them below and click Connect.", {
        appId: <b>App ID</b>, // i18n-ignore: Lark UI term
        appSecret: <b>App Secret</b>, // i18n-ignore: Lark UI term
      }),
      tNodes("Events & Callbacks: pick {longConn} for both Events and Callbacks, add event {events} and callback {card}, then publish a version.", {
        longConn: <b>Receive events via persistent connection</b>, // i18n-ignore: Lark UI term
        events: <span className="mono">im.message.receive_v1</span>,
        card: <span className="mono">card.action.trigger</span>,
      }),
    ],
    botWord: (b) => b,
    idWord: "Lark Open ID",
    idPlaceholder: "ou_0123456789abcdef",
    connectTitle: "Connect a Lark app",
    botTitle: "App",
  },
  email: {
    label: "Email",
    intro: "Talk to your personal assistant by email. You give it a new mailbox of its own (at Gmail, iCloud, Fastmail, GMX, …), connect it here with an app password, and link your own address. The assistant answers your mails in the same thread, with the same access as your chats.",
    keys: [
      { name: "address", label: "Mailbox address", placeholder: "agent@example.com", text: true }, // i18n-ignore: tr() at render
      { name: "password", label: "App password", placeholder: "abcd efgh ijkl mnop", tip: "It stays on this server, readable only by Taskdesk" }, // i18n-ignore: tr() at render
      { name: "imapHost", label: "IMAP server", placeholder: "Optional: imap.example.com", text: true, optional: true, tip: "Only for other providers (Gmail, iCloud, Fastmail, Yahoo, GMX and web.de need none); host or host:port" }, // i18n-ignore: tr() at render
      { name: "smtpHost", label: "SMTP server", placeholder: "Optional: smtp.example.com", text: true, optional: true, tip: "Only for other providers; host or host:port (465 by default)" }, // i18n-ignore: tr() at render
    ],
    linkTaps: false,
    commands: () => tNodes("a mail that only says {new} starts a fresh chat, {stop} stops the agent, {help} lists them", { new: <b>new</b>, stop: <b>stop</b>, help: <b>help</b> }),
    keySteps: () => [
      t("Make a new mailbox for the assistant, or use a spare one (never your main one: the assistant reads every mail that comes in)."),
      tNodes("Make an app password for it in the provider's security settings (Gmail: {gmail}, iCloud: {icloud}).", {
        gmail: (
          <a href="https://myaccount.google.com/apppasswords" target="_blank" rel="noreferrer">
            {t("App passwords")}
          </a>
        ),
        icloud: (
          <a href="https://account.apple.com/account/manage" target="_blank" rel="noreferrer">
            {t("Sign-In and Security")}
          </a>
        ),
      }),
      t("Type the address and paste the app password here. Outlook and Hotmail do not allow app passwords any more."),
    ],
    botWord: (b) => b,
    idWord: "Email address",
    idPlaceholder: "you@example.com",
    connectTitle: "Connect a mailbox",
    botTitle: "Mailbox",
    points: "Photos and files come and go as attachments, voice notes too. Questions come as a numbered list: answer with the number.",
    linkStep: (st) =>
      tNodes("From your own address, write a mail to {address} with this code (as the subject or the text):", {
        address: st.link ? (
          <a href={st.link} data-testid="ch-open">
            {st.bot}
          </a>
        ) : (
          st.bot
        ),
      }),
    secretWord: "app password",
    email: true,
  },
};

/** The words for a messenger's state. */
export function channelStateText(s: Pick<ChannelStatus, "state" | "bot" | "linked">): { text: string; tone: "ok" | "bad" | "" } {
  if (!s.bot) return { text: t("Not set up"), tone: "" };
  if (s.state === "error") return { text: t("Problem"), tone: "bad" };
  if (s.state !== "connected") return { text: t("Connecting…"), tone: "" };
  return s.linked ? { text: t("Linked"), tone: "ok" } : { text: t("Not linked yet"), tone: "" };
}

/** The line on top of every personal assistant channel page: this is the assistant's own channel, not one of the
 * person's accounts. Agents that read the person's own mail or Slack and write drafts live in the Inbox. */
export function AssistantNote({ mail, inboxOn }: { mail?: boolean; inboxOn?: boolean }) {
  const tr = useT();
  const tn = useTN();
  const marks = { title: <b>{tr("Personal assistant channel.")}</b>, inbox: <a href="#/inbox">{tr("Inbox")}</a> };
  return (
    <Notice tone="info" as="p" className="pa-note">
      {inboxOn
        ? mail
          ? tn("{title} The assistant has this mailbox for itself and writes here only with you and the people you allow. Not your own mailbox: agents that read your own mail and Slack and write drafts for you are set up in the {inbox} › Channels and style.", marks)
          : tn("{title} The assistant has this account for itself and writes here only with you and the people you allow. Not your own accounts: agents that read your own mail and Slack and write drafts for you are set up in the {inbox} › Channels and style.", marks)
        : mail
          ? tn("{title} The assistant has this mailbox for itself and writes here only with you and the people you allow.", marks)
          : tn("{title} The assistant has this account for itself and writes here only with you and the people you allow.", marks)}
    </Notice>
  );
}

export function MessengerPage({ id, onChanged, flash, inboxOn }: { id: ChannelId; onChanged: () => void; flash: (m: string) => void; inboxOn?: boolean }) {
  const tr = useT();
  const [confirmUi, ask] = useConfirm();
  const tn = useTN();
  const spec = MESSENGERS[id]!;
  const name = tr(spec.label);
  // What the person links: an address (Email) or an account; what Taskdesk writes as: a bot, an app (Slack) or a mailbox.
  const kind = spec.email ? "mailbox" : spec.botTitle === "App" ? "app" : "bot";
  const [st, setSt] = useState<ChannelStatus | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [keys, setKeys] = useState<Record<string, string>>({});
  const filled = spec.keys.every((k) => k.optional || keys[k.name]?.trim());
  const [add, setAdd] = useState("");
  const live = useRef(true);
  const reqSeq = useRef(0);
  const inFlight = useRef(false);

  const load = useCallback(
    (force = true) => {
      if (!force && inFlight.current) return;
      const seq = ++reqSeq.current;
      inFlight.current = true;
      return api
        .channel(id)
        .then((s) => {
          if (!live.current || seq !== reqSeq.current) return;
          setSt((old) => {
            // The code was used: the account is linked now.
            if (old?.code && s.allow.length > old.allow.length) {
              onChanged();
              flash(t("{name} linked.", { name: t(spec.label) }));
              return s;
            }
            // The code is only in the answer to the link request: keep showing it while it is valid.
            return old?.code && (old.until ?? 0) > Date.now() ? { ...s, code: old.code, link: old.link, until: old.until } : s;
          });
        })
        .catch((e) => live.current && seq === reqSeq.current && setError((e as Error).message))
        .finally(() => {
          if (seq === reqSeq.current) inFlight.current = false;
        });
    },
    [id, onChanged, flash, spec.label],
  );
  useEffect(() => {
    live.current = true;
    setSt(null);
    void load(true);
    return () => {
      live.current = false;
    };
  }, [load]);
  // While a link code waits (or the bot connects), look again every 2 s.
  const polling = Boolean(st && (st.code || (st.bot && st.state === "connecting")));
  useEffect(() => {
    if (!polling) return;
    const t = setInterval(() => void load(false), 2000);
    return () => clearInterval(t);
  }, [polling, load]);

  const run = (p: Promise<ChannelStatus>, done?: string) => {
    setBusy(true);
    setError("");
    const seq = ++reqSeq.current;
    return p
      .then((s) => {
        if (seq === reqSeq.current) setSt(s);
        onChanged();
        if (done) flash(done);
        return true;
      })
      .catch((e) => {
        setError((e as Error).message);
        return false;
      })
      .finally(() => setBusy(false));
  };
  const connect = async () => {
    if (await run(api.channelSetup(id, Object.fromEntries(spec.keys.map((k) => [k.name, (keys[k.name] ?? "").trim()]))), tr("{name} connected.", { name }))) setKeys({});
  };
  const unlink = async () => {
    const what = kind === "mailbox" ? tr("the mailbox's app password") : kind === "app" ? tr("the app's token") : tr("the bot's token");
    if (!(await ask({ title: tr("Disconnect {name}?", { name }), body: tr("Taskdesk forgets {what} and who may write. Connect it again any time.", { what }), action: tr("Disconnect") }))) return;
    void run(api.channelUnlink(id), tr("{name} disconnected.", { name }));
  };
  const saveAllow = (list: string[]) => run(api.channelAllow(id, list), tr("Saved who may write to the assistant."));

  if (!st) {
    return (
      <>
        <SetTitle title={name} />
        {error ? (
          <Notice tone="danger" inline as="p" className="mrow">{error}</Notice>
        ) : (
          <SetGroup>
            <SkeletonRows variant="settings" rows={3} label={tr("Loading…")} trailing="switch" />
          </SetGroup>
        )}
      </>
    );
  }
  const state = channelStateText(st);
  const minutes = st.until ? Math.max(1, Math.round((st.until - Date.now()) / 60000)) : 0;
  const botLink = (
    <>
      {st.link ? (
        <a href={st.link} target="_blank" rel="noreferrer" data-testid="ch-open">
          {spec.botWord(st.bot ?? "")}
        </a>
      ) : (
        spec.botWord(st.bot ?? "")
      )}
    </>
  );
  return (
    <>
      {/* What it does and who reaches it: behind the title's ⓘ. Where messages go (privacy) stays on the page, at its end. */}
      <SetTitle
        title={name}
        info={
          <>
            <p>{tr(spec.intro)}</p>
            <ul className="wa-points">
              <li>{spec.email ? tr("Only the addresses you link or allow below reach the assistant. Every other mail is ignored.") : tr("Only the accounts you link or allow below reach the assistant. Every other chat is ignored.")}</li>
              <li>{tr(spec.points ?? "Voice notes work (Taskdesk writes them down), and so do photos and files. Questions come with buttons.")}</li>
              <li>{tn("Commands: {list}.", { list: spec.commands() })}</li>
            </ul>
          </>
        }
      >
        <span data-testid="ch-state">
          <Badge tone={state.tone || "neutral"}>{state.text.endsWith("…") ? <Shimmer>{state.text}</Shimmer> : state.text}</Badge>
        </span>
      </SetTitle>
      <AssistantNote mail={spec.email} inboxOn={inboxOn} />

      {!st.bot ? (
        <SetGroup title={tr(spec.connectTitle)}>
          <div className="mrow">
            <ol className="wa-steps ch-steps">
              {spec.keySteps(st).map((s, i) => (
                <li key={i}>{s}</li>
              ))}
            </ol>
          </div>
          {spec.keys.map((k, i) => (
            <SetRow key={k.name} label={tr(k.label)} tip={tr(k.tip ?? "It stays on this server, readable only by Taskdesk")}>
              <Input
                className="set-input mono"
                type={k.text ? "text" : "password"}
                autoComplete="off"
                value={keys[k.name] ?? ""}
                onChange={(e) => setKeys((v) => ({ ...v, [k.name]: e.target.value }))}
                onKeyDown={(e) => e.key === "Enter" && filled && void connect()}
                placeholder={tr(k.placeholder)}
                aria-label={tr(k.label)}
                spellCheck={false}
                data-testid={`ch-key-${k.name}`}
              />
              {i === spec.keys.length - 1 && (
                <Button busy={busy} variant="primary" size="sm" onClick={() => void connect()} disabled={busy || !filled} data-testid="ch-connect">
                  {busy ? tr("Connecting…") : tr("Connect")}
                </Button>
              )}
            </SetRow>
          ))}
        </SetGroup>
      ) : (
        <SetGroup title={tr(spec.botTitle)}>
          <SetRow
            label={<span className="mono">{spec.botWord(st.bot)}{st.team ? <span className="ch-id"> · {st.team}</span> : null}</span>}
          >
            <Badge tone={st.state === "connected" ? "ok" : st.state === "error" ? "bad" : "neutral"}>{st.state === "connected" ? tr("Connected") : st.state === "error" ? tr("Problem") : <Shimmer>{tr("Connecting…")}</Shimmer>}</Badge>
            <Button size="sm" onClick={() => void unlink()} disabled={busy} tip={tr("Forget the bot's token and who may write")}>
              {tr("Disconnect")}
            </Button>
            {confirmUi}
          </SetRow>
          {st.error && <Notice tone="danger" inline as="p" className="mrow">{st.error}</Notice>}
        </SetGroup>
      )}

      {st.bot && (
        <SetGroup title={spec.email ? tr("Link your address") : tr("Link your account")} note={st.code ? undefined : spec.email ? tr("Links the address you send the code from. Do it once per address.") : tr("Links the {name} account you send the code from. Do it once per account.", { name })}>
          {st.code ? (
            <div className="mrow wa-code-box">
              <ol className="wa-steps">
                {spec.linkFirst?.(st) && <li>{spec.linkFirst(st)}</li>}
                <li>
                  {spec.linkStep
                    ? spec.linkStep(st)
                    : st.link && spec.linkTaps
                    ? tn("Open {bot} in {name} and tap Start, or send it this code:", { bot: botLink, name })
                    : spec.linkTaps
                    ? tn("Open {bot} in {name} or send it this code:", { bot: botLink, name })
                    : tn("Open {bot} in {name} and send it this code in a direct message:", { bot: botLink, name })}
                </li>
                <li>{tr("This page shows “Linked” by itself. The code works for {n} min.", { n: minutes })}</li>
              </ol>
              <span className="wa-code mono" data-testid="ch-code">
                {st.code}
              </span>
            </div>
          ) : (
            <SetRow label="">
              <Button variant={st.allow.length ? "outline" : "primary"} size="sm" onClick={() => void run(api.channelLink(id))} disabled={busy || st.state !== "connected"} data-testid="ch-link">
                {st.allow.length ? (spec.email ? tr("Link another address") : tr("Link another account")) : spec.email ? tr("Link my address") : tr("Link my {name}", { name })}
              </Button>
            </SetRow>
          )}
        </SetGroup>
      )}

      {st.bot && (
        <SetGroup title={tr("Who may write to the assistant")}>
          {st.allow.length === 0 && <SetRow label={tr("Nobody yet: link your account above.")} />}
          {st.allow.map((n) => (
            <SetRow
              key={n}
              label={
                <span>
                  {st.names?.[n] ? <>{st.names[n]} </> : null}
                  <span className="mono ch-id">{n}</span>
                </span>
              }
              tip={tr(spec.idWord)}
            >
              <Button variant="ghost" size="sm" onClick={() => void saveAllow(st.allow.filter((x) => x !== n))} disabled={busy} tip={spec.email ? tr("Remove this address") : tr("Remove this account")}>
                {tr("Remove")}
              </Button>
            </SetRow>
          ))}
        </SetGroup>
      )}
      {st.bot && (
        <SetAdvanced>
          <SetRow label={spec.email ? tr("Add an address") : tr("Add an account by ID")} tip={tr("A {id}; linking with a code is easier", { id: tr(spec.idWord) })}>
            <Input
              className="set-input mono"
              value={add}
              onChange={(e) => setAdd(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && add.trim()) void saveAllow([...st.allow, add.trim()]).then((ok) => ok && setAdd(""));
              }}
              placeholder={spec.idPlaceholder}
              aria-label={spec.email ? tr("Add an address") : tr("Add an account by ID")}
              spellCheck={false}
            />
            <Button size="sm" onClick={() => void saveAllow([...st.allow, add.trim()]).then((ok) => ok && setAdd(""))} disabled={busy || !add.trim()}>
              {tr("Add")}
            </Button>
          </SetRow>
        </SetAdvanced>
      )}
      {error && <Notice tone="danger" inline as="p" className="mrow">{error}</Notice>}
      <SetFoot>
        <b>{tr("Privacy")}</b>{" "}
        {tn(
          kind === "mailbox"
            ? "Messages go through your mail provider's servers to your mailbox, and from there to this server; its app password and the chat log stay in Taskdesk's data folder here. Use one chat: the messengers share one assistant chat, which answers where you wrote last. An admin turns {name} off for the whole server with {env}."
            : kind === "app"
            ? "Messages go through {name}'s servers to your app, and from there to this server; its tokens and the chat log stay in Taskdesk's data folder here. Use one chat: the messengers share one assistant chat, which answers where you wrote last. An admin turns {name} off for the whole server with {env}."
            : "Messages go through {name}'s servers to your bot, and from there to this server; its token and the chat log stay in Taskdesk's data folder here. Use one chat: the messengers share one assistant chat, which answers where you wrote last. An admin turns {name} off for the whole server with {env}.",
          { name, env: <span className="mono">TASKDESK_{id.toUpperCase()}=off</span> },
        )}
      </SetFoot>
    </>
  );
}
