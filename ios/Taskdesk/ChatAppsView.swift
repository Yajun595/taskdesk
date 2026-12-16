import SwiftUI

/// Settings › Messenger apps, as the web's (App.tsx `chats`, web/WhatsApp.tsx, web/Messenger.tsx): the personal assistant's
/// own accounts on the messengers. The list (WhatsApp, Telegram, Slack, Discord, Email: the ones this server offers) and
/// each messenger's page as a child page: connect the bot or link the number, link your own account with a one-time
/// code, and who may write. The same calls as the web (server/routes/whatsapp.ts, server/routes/channels.ts); keys go to
/// the server and never come back. docs/channels.md, docs/whatsapp.md.

/// GET /api/chat: the messengers this server offers (WhatsApp has its own state below).
struct ChatSummary: Decodable, Equatable {
    struct Channel: Decodable, Equatable { var id: String; var label: String; var linked: Bool }
    var channels: [Channel]
}
/// GET /api/whatsapp: the cheap state (the own number masked).
struct WhatsAppSummary: Decodable, Equatable {
    var available: Bool
    var linked: Bool
    var state: String
    var number: String?
}
/// GET /api/whatsapp/status: the whole state; `qr` a data: URL while a link waits for the scan, `code` a pairing code.
struct WhatsAppStatus: Decodable, Equatable {
    var available: Bool
    var state: String
    var number: String?
    var allow: [String]
    var notes: String
    var line: String?
    var qr: String?
    var code: String?
    var error: String?
}
/// GET /api/channels/<id>: a messenger's state; `bot` the account Taskdesk writes as, `code`/`link`/`until` only right
/// after a link request.
struct ChannelStatus: Decodable, Equatable {
    var available: Bool
    var state: String
    var bot: String?
    var team: String?
    var manifest: String?
    var invite: String?
    var allow: [String]
    var names: [String: String]?
    var linked: Bool
    var error: String?
    var code: String?
    var link: String?
    var until: Double?
}
struct WhatsAppInvite: Decodable, Equatable { var code: String; var until: Double }

extension API {
    func chatSummary() async throws -> ChatSummary { try JSONDecoder().decode(ChatSummary.self, from: await send("/api/chat", timeout: 15)) }
    func whatsappSummary() async throws -> WhatsAppSummary { try JSONDecoder().decode(WhatsAppSummary.self, from: await send("/api/whatsapp", timeout: 15)) }
    func whatsappStatus() async throws -> WhatsAppStatus { try JSONDecoder().decode(WhatsAppStatus.self, from: await send("/api/whatsapp/status", timeout: 20)) }
    /// `phone`: a pairing code for that number instead of the QR code.
    func whatsappLink(phone: String?) async throws -> WhatsAppStatus {
        var body: [String: Any] = [:]
        if let phone { body["phone"] = phone }
        return try JSONDecoder().decode(WhatsAppStatus.self, from: await send("/api/whatsapp/link", method: "POST", body: body, timeout: 30))
    }
    func whatsappUnlink() async throws -> WhatsAppStatus { try JSONDecoder().decode(WhatsAppStatus.self, from: await send("/api/whatsapp/unlink", method: "POST", body: [:], timeout: 20)) }
    func whatsappAllow(_ numbers: [String]) async throws -> WhatsAppStatus {
        try JSONDecoder().decode(WhatsAppStatus.self, from: await send("/api/whatsapp/allow", method: "POST", body: ["numbers": numbers], timeout: 20))
    }
    func whatsappInvite(person: String) async throws -> WhatsAppInvite {
        try JSONDecoder().decode(WhatsAppInvite.self, from: await send("/api/whatsapp/invite", method: "POST", body: ["person": person], timeout: 20))
    }
    func channel(_ id: String) async throws -> ChannelStatus { try JSONDecoder().decode(ChannelStatus.self, from: await send("/api/channels/\(id)", timeout: 20)) }
    func channelSetup(_ id: String, _ keys: [String: String]) async throws -> ChannelStatus {
        try JSONDecoder().decode(ChannelStatus.self, from: await send("/api/channels/\(id)/setup", method: "POST", body: keys, timeout: 45))
    }
    func channelLink(_ id: String) async throws -> ChannelStatus { try JSONDecoder().decode(ChannelStatus.self, from: await send("/api/channels/\(id)/link", method: "POST", body: [:], timeout: 20)) }
    func channelAllow(_ id: String, _ ids: [String]) async throws -> ChannelStatus {
        try JSONDecoder().decode(ChannelStatus.self, from: await send("/api/channels/\(id)/allow", method: "POST", body: ["ids": ids], timeout: 20))
    }
    func channelUnlink(_ id: String) async throws -> ChannelStatus { try JSONDecoder().decode(ChannelStatus.self, from: await send("/api/channels/\(id)/unlink", method: "POST", body: [:], timeout: 20)) }
}

/// Text with markdown links and bold (the web's tNodes with <a> and <b>).
private func md(_ s: String) -> Text { Text((try? AttributedString(markdown: s)) ?? AttributedString(s)) }

/// One row of the Messenger apps list: a messenger with its state (the web's `chatApps`).
struct ChatApp: Identifiable, Equatable {
    let id: String
    let label: String
    /// "Linked", a WhatsApp state, or nil (not set up).
    let state: String?
    let warn: Bool

    /// The rows the web shows: WhatsApp when the server runs it, then the other messengers it offers. Empty while the
    /// personal assistant is off (its switch on top of Settings › Messenger apps).
    static func list(_ f: FeatureFacts) -> [ChatApp] {
        guard f.on("assistant") else { return [] }
        var out: [ChatApp] = []
        if let wa = f.whatsapp, wa.available {
            out.append(ChatApp(id: "whatsapp", label: "WhatsApp", state: WhatsAppWords.state(linked: wa.linked, state: wa.state, number: wa.number).text, warn: wa.linked && wa.state != "connected" && wa.state != "connecting"))
        }
        for id in ["telegram", "slack", "discord", "lark", "email"] {
            guard let c = f.chat?.channels.first(where: { $0.id == id }) else { continue }
            out.append(ChatApp(id: id, label: Messengers.spec(id).label, state: c.linked ? tr("Linked") : nil, warn: false))
        }
        return out
    }
}

enum WhatsAppWords {
    /// The words for a state: linked and up, linked but down, or not linked (web/WhatsApp.tsx waStateText).
    static func state(linked: Bool, state: String, number: String?) -> (text: String, ok: Bool, bad: Bool) {
        if state == "connected" { return (tr("Linked"), true, false) }
        if state == "linking" { return (tr("Waiting for the scan"), false, false) }
        if linked || number != nil { return (state == "connecting" ? tr("Connecting…") : tr("Disconnected"), false, true) }
        return (tr("Not linked"), false, false)
    }

    /// A phone number as WhatsApp keys it (web/WhatsApp.tsx waNumber, the server's normalizeNumber): digits with the
    /// country code, else nil.
    static func number(_ raw: String) -> String? {
        var d = String(raw.filter { $0.isASCII && ($0.isNumber || $0 == "+") })
        if d.hasPrefix("+") { d.removeFirst() } else if d.hasPrefix("00") { d.removeFirst(2) }
        d = d.filter { $0.isASCII && $0.isNumber }
        guard (7...15).contains(d.count), d.first != "0" else { return nil }
        return d
    }
}

struct ChatAppsView: View {
    @EnvironmentObject var store: Store
    @State private var facts: FeatureFacts?
    @State private var error: String?
    private typealias C = SettingsTree.Chats

    var body: some View {
        Form {
            Section {
                // The Personal assistant's own switch on top (a module goes with its domain); its messengers below.
                FeatureSwitch(id: "assistant") { facts = $0 }
                if let facts {
                    let apps = ChatApp.list(facts)
                    // The spec's rows in its order (SettingsTree.Chats), each only where this server offers it.
                    ForEach(C.rows.compactMap { label in apps.first { $0.label == label } }) { app in
                        NavigationLink {
                            if app.id == "whatsapp" { WhatsAppView() } else { MessengerView(id: app.id) }
                        } label: {
                            HStack {
                                Text(tr(app.label))
                                Spacer()
                                if let s = app.state, s != tr("Not linked") {
                                    Text(s).font(.caption.weight(.semibold)).foregroundStyle(app.warn ? Color.orange : s == tr("Linked") ? Palette.live : .secondary)
                                }
                            }
                        }
                    }
                } else if error == nil {
                    SkeletonRows(count: 3)
                }
            } footer: {
                Text(error ?? tr("Its own accounts on your messengers. It answers where you wrote last."))
            }
        }
        .navigationTitle(tr(SettingsTree.entry("chats").key))
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
        .refreshable { await load() }
    }

    private func load() async {
        guard let api = store.api else { return }
        do {
            facts = try await FeatureFacts.load(api)
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }
}

/// The line on top of every assistant channel page: this is the assistant's own account, not one of the person's.
private struct AssistantNote: View {
    var mail = false
    var body: some View {
        Section {
            md(mail
                ? tr("{title} The assistant has this mailbox for itself and writes here only with you and the people you allow. Not your own mailbox: agents that read your own mail and Slack and write drafts for you are set up in the {inbox} › Channels and style.", ["title": "**" + tr("Personal assistant channel.") + "**", "inbox": tr("Inbox")])
                : tr("{title} The assistant has this account for itself and writes here only with you and the people you allow. Not your own accounts: agents that read your own mail and Slack and write drafts for you are set up in the {inbox} › Channels and style.", ["title": "**" + tr("Personal assistant channel.") + "**", "inbox": tr("Inbox")]))
                .font(.subheadline).foregroundStyle(.secondary)
        }
    }
}

// MARK: - WhatsApp

/// Settings › Messenger apps › WhatsApp (web/WhatsApp.tsx): a number of its own linked as a WhatsApp linked device (a QR
/// code shown here and scanned with that number's phone, or a pairing code), who may write, sharing the number with
/// another person of the server, and Unlink.
struct WhatsAppView: View {
    @EnvironmentObject var store: Store
    @State private var st: WhatsAppStatus?
    @State private var error: String?
    @State private var busy = false
    @State private var byCode = false
    @State private var phone = ""
    @State private var add = ""
    @State private var mine = ""
    @State private var second = false
    @State private var confirmUnlink = false
    @State private var shareWho = ""
    @State private var made: (person: String, code: String, until: Date)?
    @State private var shareError: String?
    private let timer = Timer.publish(every: 2, on: .main, in: .common).autoconnect()

    var body: some View {
        Form {
            if let st {
                let s = WhatsAppWords.state(linked: st.number != nil, state: st.state, number: st.number)
                let linked = st.state == "connected" || st.number != nil
                Section {
                    LabeledContent(tr("State")) { Text(s.text).foregroundStyle(s.ok ? Palette.live : s.bad ? Color.red : .secondary) }
                } footer: {
                    Text(tr("Give Taskdesk a WhatsApp number of its own (a second SIM, an eSIM or a WhatsApp Business number) and link it here. Then you write to that number from your own WhatsApp: the assistant answers there, with the same access as your chats.") + " " + tr("Only the numbers you allow below reach the assistant. Every other chat, group or status is ignored.") + " " + tr("Voice notes work (Taskdesk writes them down), and so do photos and files."))
                }
                AssistantNote()
                if let line = st.line {
                    Section(tr("Your chat")) {
                        LabeledContent(tr("Runs on the number of"), value: line)
                    }
                } else if linked {
                    Section(tr("Linked number")) {
                        HStack {
                            Text(st.number.map { "+" + $0 } ?? "—").font(.body.monospaced())
                            Spacer()
                            Button(tr("Unlink"), role: .destructive) { confirmUnlink = true }.disabled(busy)
                        }
                    }
                } else if st.allow.isEmpty {
                    ownNumberSection()
                } else {
                    secondSection(st)
                    if second || st.state == "linking" { linkSection(st) }
                }
                if st.line == nil, linked { shareSection(st) }
                if st.line == nil, linked || !st.allow.isEmpty { allowSection(st) }
                Section {
                    LabeledContent(tr("Agent's folder for this chat")) { Text(st.notes).font(.caption.monospaced()).multilineTextAlignment(.trailing) }
                } header: { Text(tr("Privacy")) } footer: {
                    Text(tr("Linking uses the WhatsApp Web protocol through an unofficial library (Baileys), not a WhatsApp business API. WhatsApp may limit or block numbers that act like bots, so use a number of its own, not your main one. The link keys and the chat log stay on this server, in Taskdesk's data folder. An admin turns WhatsApp off for the whole server with {env}.", ["env": "TASKDESK_WHATSAPP=off"]))
                }
            } else if error == nil {
                Section { SkeletonRows(count: 3) }
            }
            if let error { Section { Text(error).foregroundStyle(.red) } }
        }
        .navigationTitle("WhatsApp")
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
        .onReceive(timer) { _ in if st?.state == "linking" || st?.state == "connecting" { Task { await load() } } }
        .confirmationDialog(tr("Unlink WhatsApp? Taskdesk logs out as a linked device of that number. Link it again any time."), isPresented: $confirmUnlink, titleVisibility: .visible) {
            Button(tr("Unlink"), role: .destructive) { Task { await run({ try await $0.whatsappUnlink() }, done: tr("WhatsApp unlinked.")) } }
        }
    }

    /// Step 1 (web): the person's own number first. They write to the assistant from it, so it is never the linked one.
    @ViewBuilder private func ownNumberSection() -> some View {
        Section {
            HStack {
                TextField(tr("Your WhatsApp number"), text: $mine, prompt: Text(verbatim: "+1 555 0100")).keyboardType(.phonePad)
                Button(tr("Continue")) { Task { await saveMine() } }
                    .disabled(busy || mine.trimmingCharacters(in: .whitespaces).isEmpty)
            }
        } header: { Text(tr("Step 1: Your own WhatsApp number")) } footer: {
            Text(tr("The number you use WhatsApp with every day. You write to the assistant from it, so it stays as it is and is never linked to Taskdesk."))
        }
    }

    /// Step 2 (web): a second WhatsApp with a number of its own, confirmed before the link shows.
    @ViewBuilder private func secondSection(_ st: WhatsAppStatus) -> some View {
        let own = st.allow.map { "+" + $0 }.joined(separator: ", ")
        let linking = st.state == "linking"
        Section {
            Text(tr("Do not link your own WhatsApp ({number}). A WhatsApp account cannot chat with itself: Taskdesk needs a WhatsApp account of its own, with a second number.", ["number": own]))
            VStack(alignment: .leading, spacing: 6) {
                ForEach(Array([
                    tr("Get a second number: a second SIM, an eSIM or a prepaid number."),
                    tr("Install WhatsApp Business as a second app on your phone. It runs next to your normal WhatsApp."),
                    tr("Register WhatsApp Business with the second number. It stays empty: it is the assistant's account."),
                    tr("Link that account below, never your own WhatsApp."),
                ].enumerated()), id: \.offset) { i, step in
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(verbatim: "\(i + 1).").foregroundStyle(.secondary)
                        Text(step)
                    }
                }
            }
            Toggle(tr("I set up a second WhatsApp with another number, not {number}", ["number": own]), isOn: Binding(get: { second || linking }, set: { second = $0 }))
                .disabled(linking)
            if !second, !linking, let e = st.error { Text(e).foregroundStyle(.red) }
        } header: { Text(tr("Step 2: A second WhatsApp for Taskdesk")) }
    }

    /// Step 3 (web): link the second WhatsApp, by QR code or a code for its number.
    @ViewBuilder private func linkSection(_ st: WhatsAppStatus) -> some View {
        Section {
            if st.state != "linking" {
                Picker(tr("How"), selection: $byCode) {
                    Text(tr("QR code")).tag(false)
                    Text(tr("Code by phone number")).tag(true)
                }
                if byCode {
                    TextField(tr("The second number"), text: $phone, prompt: Text(verbatim: "+1 555 0100")).keyboardType(.phonePad)
                }
                Button(busy ? tr("Starting…") : byCode ? tr("Get the code") : tr("Show the QR code")) {
                    Task { await link(st) }
                }
                .disabled(busy || (byCode && phone.trimmingCharacters(in: .whitespaces).isEmpty))
                .shimmer(busy)
            } else {
                if let code = st.code {
                    Text(tr("Open the second WhatsApp (WhatsApp Business), not your own: Settings › Linked devices › Link a device."))
                    Text(tr("Tap “Link with phone number instead” and type this code:"))
                    Text(code).font(.title2.monospaced().weight(.semibold)).textSelection(.enabled)
                } else {
                    if let img = qrImage(st.qr) {
                        Image(uiImage: img).interpolation(.none).resizable().scaledToFit().frame(maxWidth: 240).frame(maxWidth: .infinity)
                            .accessibilityLabel(tr("WhatsApp link QR code"))
                    } else {
                        Skeleton(width: 240, height: 240, radius: 12).frame(maxWidth: .infinity)
                    }
                    Text(tr("Open the second WhatsApp (WhatsApp Business), not your own."))
                    Text(tr("Settings › Linked devices › Link a device."))
                    Text(tr("Scan this code. This page turns to “Linked” by itself."))
                }
                Button(tr("Cancel")) { Task { await run({ try await $0.whatsappUnlink() }) } }.disabled(busy)
            }
            if let e = st.error { Text(e).foregroundStyle(.red) }
        } header: { Text(tr("Step 3: Link the second WhatsApp")) } footer: {
            Text(tr("Taskdesk shows up on the phone as a linked device (like WhatsApp Web), named “Taskdesk”. You can remove it there any time: Settings › Linked devices."))
        }
    }

    /// The own number can never be the linked one (the server refuses it too).
    private func link(_ st: WhatsAppStatus) async {
        if byCode, let n = WhatsAppWords.number(phone), st.allow.contains(n) {
            error = tr("That is your own WhatsApp number. Link the second WhatsApp with its own number instead.")
            return
        }
        await run({ try await $0.whatsappLink(phone: byCode ? phone : nil) })
    }

    private func saveMine() async {
        guard let n = WhatsAppWords.number(mine) else {
            error = tr("Write your number with its country code, e.g. +1 555 0100.")
            return
        }
        if await saveAllow([n]) { mine = "" }
    }

    @ViewBuilder private func allowSection(_ st: WhatsAppStatus) -> some View {
        Section {
            ForEach(st.allow, id: \.self) { n in
                Text("+" + n).font(.body.monospaced())
                    .swipeActions { Button(tr("Remove"), role: .destructive) { Task { await saveAllow(st.allow.filter { $0 != n }) } } }
                    .contextMenu { Button(tr("Remove"), systemImage: "trash", role: .destructive) { Task { await saveAllow(st.allow.filter { $0 != n }) } } }
            }
            HStack {
                TextField(tr("Add a number"), text: $add).keyboardType(.phonePad)
                Button(tr("Add")) { Task { if await saveAllow(st.allow + [add.trimmingCharacters(in: .whitespaces)]) { add = "" } } }
                    .disabled(busy || add.trimmingCharacters(in: .whitespaces).isEmpty)
            }
        } header: { Text(tr("Who may write to the assistant")) } footer: {
            if st.allow.isEmpty { Text(tr("Nobody yet: add your own WhatsApp number, with the country code.")) }
        }
    }

    /// Shared server: a one-time code (24 h) for another person of this server to use this number with their own agent.
    @ViewBuilder private func shareSection(_ st: WhatsAppStatus) -> some View {
        let others = store.people.values.filter { $0.id != store.me?.person }.sorted { $0.name < $1.name }
        if store.multiplayer, !others.isEmpty {
            Section {
                Picker(tr("Invite"), selection: $shareWho) {
                    Text(tr("Pick a person")).tag("")
                    ForEach(others) { p in Text(p.name).tag(p.id) }
                }
                Button(tr("Make code")) { Task { await invite() } }.disabled(busy || shareWho.isEmpty)
                if let made {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(tr("Code for {name}", ["name": store.people[made.person]?.name ?? made.person])).font(.subheadline)
                        Text(made.code).font(.title3.monospaced().weight(.semibold)).textSelection(.enabled)
                        Text(tr("Valid until {when}", ["when": made.until.formatted(date: .abbreviated, time: .shortened)])).font(.caption).foregroundStyle(.secondary)
                        Text(st.number.map { tr("They send it from their WhatsApp to {number}.", ["number": "+" + $0]) } ?? tr("They send it from their WhatsApp to this number.")).font(.caption).foregroundStyle(.secondary)
                    }
                }
                if let shareError { Text(shareError).foregroundStyle(.red) }
            } header: { Text(tr("Share this number")) } footer: {
                Text(tr("Another person of this server writes to their own agent through your number. Their messages never reach yours."))
            }
        }
    }

    private func qrImage(_ dataURL: String?) -> UIImage? {
        guard let s = dataURL, let comma = s.firstIndex(of: ","), let data = Data(base64Encoded: String(s[s.index(after: comma)...])) else { return nil }
        return UIImage(data: data)
    }

    private func load() async {
        guard let api = store.api else { return }
        do {
            st = try await api.whatsappStatus()
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }

    @discardableResult private func run(_ call: (API) async throws -> WhatsAppStatus, done: String? = nil) async -> Bool {
        guard let api = store.api else { return false }
        busy = true
        error = nil
        defer { busy = false }
        do {
            st = try await call(api)
            if let done { store.show(done, undo: nil, reopen: nil) }
            return true
        } catch {
            self.error = error.localizedDescription
            return false
        }
    }

    @discardableResult private func saveAllow(_ list: [String]) async -> Bool {
        await run({ try await $0.whatsappAllow(list) }, done: tr("Saved who may write to the assistant."))
    }

    private func invite() async {
        guard let api = store.api, !shareWho.isEmpty else { return }
        busy = true
        shareError = nil
        defer { busy = false }
        do {
            let r = try await api.whatsappInvite(person: shareWho)
            made = (shareWho, r.code, Date(timeIntervalSince1970: r.until / 1000))
        } catch {
            shareError = error.localizedDescription
        }
    }
}

// MARK: - Telegram, Slack, Discord, Email

/// What differs per messenger (web/Messenger.tsx MESSENGERS): the words, the key fields and the steps to get them.
struct MessengerSpec {
    struct Key { let name: String; let label: String; let placeholder: String; var text = false; var optional = false; var tip: String? }
    let label: String
    let intro: String
    let keys: [Key]
    /// How to get the keys, one step per line (markdown links).
    let keySteps: (ChannelStatus) -> [String]
    let linkTaps: Bool
    let commands: String
    let botWord: (String) -> String
    let idWord: String
    let idPlaceholder: String
    let connectTitle: String
    let botTitle: String
    var points: String?
    var email = false
}

enum Messengers {
    static func spec(_ id: String) -> MessengerSpec {
        switch id {
        case "slack":
            return MessengerSpec(
                label: "Slack",
                intro: "Talk to your personal assistant in a direct message in Slack. You add a small Slack app of your own to your workspace (two minutes, from the link below), connect it here, and link your Slack account to it. The assistant answers there, with the same access as your chats.", // i18n-ignore: tr() where shown
                keys: [MessengerSpec.Key(name: "app", label: "App-level token", placeholder: "xapp-1-…"), MessengerSpec.Key(name: "bot", label: "Bot token", placeholder: "xoxb-…")], // i18n-ignore: tr() where shown
                keySteps: { st in [
                    tr("{link} in Slack: pick your workspace, then Next and Create.", ["link": st.manifest.map { "[" + tr("Create the Taskdesk app") + "](" + $0 + ")" } ?? tr("Create the Taskdesk app")]),
                    tr("Basic Information › App-Level Tokens › {generate}: any name, add the scope {scope}, Generate. Paste the {prefix} token below.", ["generate": "**Generate Token and Scopes**", "scope": "`connections:write`", "prefix": "`xapp-`"]),
                    tr("Install App › {install} › Allow. Paste the Bot User OAuth Token ({prefix}) below.", ["install": "**Install to your workspace**", "prefix": "`xoxb-`"]),
                ] },
                linkTaps: false,
                commands: tr("{new} starts a fresh chat, {stop} stops the agent, {help} lists them (or {slash} …)", ["new": "**new**", "stop": "**stop**", "help": "**help**", "slash": "**/taskdesk new**"]),
                botWord: { "@" + $0 },
                idWord: "Slack member ID", idPlaceholder: "U012AB3CD", // i18n-ignore: tr() where shown
                connectTitle: "Connect a Slack app", botTitle: "App") // i18n-ignore: tr() where shown
        case "discord":
            return MessengerSpec(
                label: "Discord",
                intro: "Talk to your personal assistant in a direct message in Discord. You make a Discord bot of your own (free, two minutes in Discord's developer portal), connect it here, add it to one of your servers and link your Discord account to it. The assistant answers there, with the same access as your chats.", // i18n-ignore: tr() where shown
                keys: [MessengerSpec.Key(name: "token", label: "Bot token", placeholder: "MTA…")], // i18n-ignore: tr() where shown
                keySteps: { _ in [
                    tr("Open the {portal} and make a {app} (any name, e.g. Taskdesk).", ["portal": "[" + tr("Discord developer portal") + "](https://discord.com/developers/applications?new_application=true)", "app": "**New Application**"]),
                    tr("Bot › turn off {public}, then {reset} › Copy, and paste it below.", ["public": "**Public Bot**", "reset": "**Reset Token**"]),
                ] },
                linkTaps: false,
                commands: tr("{new} starts a fresh chat, {stop} stops the agent, {help} lists them", ["new": "**/new**", "stop": "**/stop**", "help": "**/help**"]),
                botWord: { "@" + $0 },
                idWord: "Discord user ID", idPlaceholder: "123456789012345678", // i18n-ignore: tr() where shown
                connectTitle: "Connect a Discord bot", botTitle: "Bot") // i18n-ignore: tr() where shown
        case "lark":
            return MessengerSpec(
                label: "Lark",
                intro: "Talk to your personal assistant in a direct message in Lark. You make a custom app in the Lark Developer Console (two minutes), connect it here, and link your Lark account to it. The assistant answers there, with the same access as your chats.", // i18n-ignore: tr() where shown
                keys: [MessengerSpec.Key(name: "appId", label: "App ID", placeholder: "cli_…", text: true), MessengerSpec.Key(name: "appSecret", label: "App Secret", placeholder: "…")], // i18n-ignore: tr() where shown
                keySteps: { _ in [
                    tr("Open the {portal} and create a {app} (any name, e.g. Taskdesk).", ["portal": "[" + tr("Lark Developer Console") + "](https://open.larksuite.com/app)", "app": "**Custom App**"]),
                    tr("Add Features › {bot}, then Permissions & Scopes: enable {scopes} (and {contact} for names).", ["bot": "**Bot**", "scopes": "`im:message`, `im:message:send_as_bot`, `im:message.p2p_msg:readonly`, `im:resource`", "contact": "`contact:user.base:readonly`"]),
                    tr("Credentials & Basic Info: copy {appId} and {appSecret}, paste them below and click Connect.", ["appId": "**App ID**", "appSecret": "**App Secret**"]),
                    tr("Events & Callbacks: pick {longConn} for both Events and Callbacks, add event {events} and callback {card}, then publish a version.", ["longConn": "**Receive events via persistent connection**", "events": "`im.message.receive_v1`", "card": "`card.action.trigger`"]),
                ] },
                linkTaps: false,
                commands: tr("{new} starts a fresh chat, {stop} stops the agent, {help} lists them", ["new": "**/new**", "stop": "**/stop**", "help": "**/help**"]),
                botWord: { $0 },
                idWord: "Lark Open ID", idPlaceholder: "ou_0123456789abcdef", // i18n-ignore: tr() where shown
                connectTitle: "Connect a Lark app", botTitle: "App") // i18n-ignore: tr() where shown
        case "email":
            return MessengerSpec(
                label: "Email",
                intro: "Talk to your personal assistant by email. You give it a new mailbox of its own (at Gmail, iCloud, Fastmail, GMX, …), connect it here with an app password, and link your own address. The assistant answers your mails in the same thread, with the same access as your chats.", // i18n-ignore: tr() where shown
                keys: [
                    MessengerSpec.Key(name: "address", label: "Mailbox address", placeholder: "agent@example.com", text: true), // i18n-ignore: tr() where shown
                    MessengerSpec.Key(name: "password", label: "App password", placeholder: "abcd efgh ijkl mnop", tip: "It stays on this server, readable only by Taskdesk"), // i18n-ignore: tr() where shown
                    MessengerSpec.Key(name: "imapHost", label: "IMAP server", placeholder: "Optional: imap.example.com", text: true, optional: true, tip: "Only for other providers (Gmail, iCloud, Fastmail, Yahoo, GMX and web.de need none); host or host:port"), // i18n-ignore: tr() where shown
                    MessengerSpec.Key(name: "smtpHost", label: "SMTP server", placeholder: "Optional: smtp.example.com", text: true, optional: true, tip: "Only for other providers; host or host:port (465 by default)"), // i18n-ignore: tr() where shown
                ],
                keySteps: { _ in [
                    tr("Make a new mailbox for the assistant, or use a spare one (never your main one: the assistant reads every mail that comes in)."),
                    tr("Make an app password for it in the provider's security settings (Gmail: {gmail}, iCloud: {icloud}).", ["gmail": "[" + tr("App passwords") + "](https://myaccount.google.com/apppasswords)", "icloud": "[" + tr("Sign-In and Security") + "](https://account.apple.com/account/manage)"]),
                    tr("Type the address and paste the app password here. Outlook and Hotmail do not allow app passwords any more."),
                ] },
                linkTaps: false,
                commands: tr("a mail that only says {new} starts a fresh chat, {stop} stops the agent, {help} lists them", ["new": "**new**", "stop": "**stop**", "help": "**help**"]),
                botWord: { $0 },
                idWord: "Email address", idPlaceholder: "you@example.com", // i18n-ignore: tr() where shown
                connectTitle: "Connect a mailbox", botTitle: "Mailbox", // i18n-ignore: tr() where shown
                points: "Photos and files come and go as attachments, voice notes too. Questions come as a numbered list: answer with the number.", // i18n-ignore: tr() where shown
                email: true)
        default:
            return MessengerSpec(
                label: "Telegram",
                intro: "Talk to your personal assistant from Telegram. You make a Telegram bot of your own (free, one minute with @BotFather), connect it here, and link your Telegram account to it. The assistant answers there, with the same access as your chats.", // i18n-ignore: tr() where shown
                keys: [MessengerSpec.Key(name: "token", label: "Bot token", placeholder: "123456789:AA…")], // i18n-ignore: tr() where shown
                keySteps: { _ in [
                    tr("In Telegram, open {bot} and send {cmd}.", ["bot": "[@BotFather](https://t.me/BotFather)", "cmd": "**/newbot**"]),
                    tr("Give it a name and a username that ends in “bot”."),
                    tr("Copy the token BotFather sends and paste it here."),
                ] },
                linkTaps: true,
                commands: tr("{new} starts a fresh chat, {stop} stops the agent, {help} lists them", ["new": "**/new**", "stop": "**/stop**", "help": "**/help**"]),
                botWord: { "@" + $0 },
                idWord: "Telegram user ID", idPlaceholder: "123456789", // i18n-ignore: tr() where shown
                connectTitle: "Connect a bot", botTitle: "Bot") // i18n-ignore: tr() where shown
        }
    }
}

/// Settings › Messenger apps › Telegram, Slack, Discord or Email (web/Messenger.tsx): connect the bot (its key), link your own
/// account (a one-time code you send to the bot once), and who may write.
struct MessengerView: View {
    let id: String
    @EnvironmentObject var store: Store
    @State private var st: ChannelStatus?
    @State private var error: String?
    @State private var busy = false
    @State private var keys: [String: String] = [:]
    @State private var add = ""
    @State private var confirmUnlink = false
    private let timer = Timer.publish(every: 2, on: .main, in: .common).autoconnect()

    private var spec: MessengerSpec { Messengers.spec(id) }
    private var name: String { tr(spec.label) }
    private var kind: String { spec.email ? "mailbox" : spec.botTitle == "App" ? "app" : "bot" } // i18n-ignore: ids
    private var filled: Bool { spec.keys.allSatisfy { $0.optional || !(keys[$0.name] ?? "").trimmingCharacters(in: .whitespaces).isEmpty } }

    var body: some View {
        Form {
            if let st {
                let state = stateText(st)
                Section {
                    LabeledContent(tr("State")) { Text(state.text).foregroundStyle(state.ok ? Palette.live : state.bad ? Color.red : .secondary) }
                } footer: {
                    md(tr(spec.intro) + " " + (spec.email ? tr("Only the addresses you link or allow below reach the assistant. Every other mail is ignored.") : tr("Only the accounts you link or allow below reach the assistant. Every other chat is ignored.")) + " " + (spec.points.map { tr($0) } ?? tr("Voice notes work (Taskdesk writes them down), and so do photos and files. Questions come with buttons.")) + " " + tr("Commands: {list}.", ["list": spec.commands]))
                }
                AssistantNote(mail: spec.email)
                if st.bot == nil { connectSection(st) } else { botSection(st) }
                if st.bot != nil {
                    linkSection(st)
                    allowSection(st)
                }
            } else if error == nil {
                Section { SkeletonRows(count: 3) }
            }
            if let error { Section { Text(error).foregroundStyle(.red) } }
            Section {
                EmptyView()
            } footer: {
                Text(tr("Privacy") + ": " + privacy)
            }
        }
        .navigationTitle(name)
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
        .onReceive(timer) { _ in if let st, st.code != nil || (st.bot != nil && st.state == "connecting") { Task { await load(poll: true) } } }
        .confirmationDialog(tr("Disconnect {name}? Taskdesk forgets {what} and who may write. Connect it again any time.", ["name": name, "what": kind == "mailbox" ? tr("the mailbox's app password") : kind == "app" ? tr("the app's token") : tr("the bot's token")]), isPresented: $confirmUnlink, titleVisibility: .visible) {
            Button(tr("Disconnect"), role: .destructive) { Task { await run({ try await $0.channelUnlink(id) }, done: tr("{name} disconnected.", ["name": name])) } }
        }
    }

    private var privacy: String {
        let env = "TASKDESK_\(id.uppercased())=off"
        switch kind {
        case "mailbox": return tr("Messages go through your mail provider's servers to your mailbox, and from there to this server; its app password and the chat log stay in Taskdesk's data folder here. Use one chat: the messengers share one assistant chat, which answers where you wrote last. An admin turns {name} off for the whole server with {env}.", ["name": name, "env": env])
        case "app": return tr("Messages go through {name}'s servers to your app, and from there to this server; its tokens and the chat log stay in Taskdesk's data folder here. Use one chat: the messengers share one assistant chat, which answers where you wrote last. An admin turns {name} off for the whole server with {env}.", ["name": name, "env": env])
        default: return tr("Messages go through {name}'s servers to your bot, and from there to this server; its token and the chat log stay in Taskdesk's data folder here. Use one chat: the messengers share one assistant chat, which answers where you wrote last. An admin turns {name} off for the whole server with {env}.", ["name": name, "env": env])
        }
    }

    /// The words for a messenger's state (web/Messenger.tsx channelStateText).
    private func stateText(_ s: ChannelStatus) -> (text: String, ok: Bool, bad: Bool) {
        if s.bot == nil { return (tr("Not set up"), false, false) }
        if s.state == "error" { return (tr("Problem"), false, true) }
        if s.state != "connected" { return (tr("Connecting…"), false, false) }
        return s.linked ? (tr("Linked"), true, false) : (tr("Not linked yet"), false, false)
    }

    @ViewBuilder private func connectSection(_ st: ChannelStatus) -> some View {
        Section {
            ForEach(Array(spec.keySteps(st).enumerated()), id: \.offset) { i, step in
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(verbatim: "\(i + 1).").foregroundStyle(.secondary)
                    md(step)
                }
            }
            ForEach(spec.keys, id: \.name) { k in
                VStack(alignment: .leading, spacing: 2) {
                    Text(tr(k.label)).font(.caption).foregroundStyle(.secondary)
                    Group {
                        if k.text {
                            TextField(tr(k.placeholder), text: binding(k.name)).keyboardType(k.name == "address" ? .emailAddress : .URL)
                        } else {
                            SecureField(tr(k.placeholder), text: binding(k.name))
                        }
                    }
                    .textInputAutocapitalization(.never).autocorrectionDisabled().font(.body.monospaced())
                }
            }
            Button(busy ? tr("Connecting…") : tr("Connect")) { Task { await connect() } }.disabled(busy || !filled).shimmer(busy)
        } header: { Text(tr(spec.connectTitle)) } footer: {
            Text(tr("It stays on this server, readable only by Taskdesk"))
        }
    }

    @ViewBuilder private func botSection(_ st: ChannelStatus) -> some View {
        Section {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text(spec.botWord(st.bot ?? "")).font(.body.monospaced())
                    if let team = st.team { Text(team).font(.caption).foregroundStyle(.secondary) }
                }
                Spacer()
                Text(st.state == "connected" ? tr("Connected") : st.state == "error" ? tr("Problem") : tr("Connecting…"))
                    .font(.caption).foregroundStyle(st.state == "connected" ? Palette.live : st.state == "error" ? Color.red : .secondary)
                    .shimmer(st.state != "connected" && st.state != "error")
            }
            Button(tr("Disconnect"), role: .destructive) { confirmUnlink = true }.disabled(busy)
            if let e = st.error { Text(e).foregroundStyle(.red) }
        } header: { Text(tr(spec.botTitle)) }
    }

    @ViewBuilder private func linkSection(_ st: ChannelStatus) -> some View {
        Section {
            if let code = st.code {
                if id == "discord", let invite = st.invite {
                    md(tr("{link} (Discord lets you write to a bot only when you share a server),", ["link": "[" + tr("Add the bot to one of your servers") + "](" + invite + ")"]))
                }
                md(linkStep(st))
                Text(code).font(.title2.monospaced().weight(.semibold)).textSelection(.enabled)
                Text(tr("This page shows “Linked” by itself. The code works for {n} min.", ["n": max(1, Int(((st.until ?? 0) / 1000 - Date().timeIntervalSince1970) / 60 + 0.5))])).font(.caption).foregroundStyle(.secondary)
            } else {
                Button(st.allow.isEmpty ? (spec.email ? tr("Link my address") : tr("Link my {name}", ["name": name])) : (spec.email ? tr("Link another address") : tr("Link another account"))) {
                    Task { await run({ try await $0.channelLink(id) }) }
                }
                .disabled(busy || st.state != "connected")
            }
        } header: { Text(spec.email ? tr("Link your address") : tr("Link your account")) } footer: {
            if st.code == nil { Text(spec.email ? tr("Links the address you send the code from. Do it once per address.") : tr("Links the {name} account you send the code from. Do it once per account.", ["name": name])) }
        }
    }

    /// The link step's first line (web/Messenger.tsx): a mail with the code, tap Start, or send the code.
    private func linkStep(_ st: ChannelStatus) -> String {
        let botText = spec.botWord(st.bot ?? "")
        let bot = st.link.map { "[" + botText + "](" + $0 + ")" } ?? botText
        if spec.email { return tr("From your own address, write a mail to {address} with this code (as the subject or the text):", ["address": bot]) }
        if st.link != nil, spec.linkTaps { return tr("Open {bot} in {name} and tap Start, or send it this code:", ["bot": bot, "name": name]) }
        if spec.linkTaps { return tr("Open {bot} in {name} or send it this code:", ["bot": bot, "name": name]) }
        return tr("Open {bot} in {name} and send it this code in a direct message:", ["bot": bot, "name": name])
    }

    @ViewBuilder private func allowSection(_ st: ChannelStatus) -> some View {
        Section {
            if st.allow.isEmpty { Text(tr("Nobody yet: link your account above.")).foregroundStyle(.secondary) }
            ForEach(st.allow, id: \.self) { n in
                VStack(alignment: .leading, spacing: 2) {
                    if let who = st.names?[n] { Text(who) }
                    Text(n).font(.caption.monospaced()).foregroundStyle(.secondary)
                }
                .swipeActions { Button(tr("Remove"), role: .destructive) { Task { await saveAllow(st.allow.filter { $0 != n }) } } }
                .contextMenu { Button(tr("Remove"), systemImage: "trash", role: .destructive) { Task { await saveAllow(st.allow.filter { $0 != n }) } } }
            }
            HStack {
                TextField(spec.email ? tr("Add an address") : tr("Add an account by ID"), text: $add)
                    .textInputAutocapitalization(.never).autocorrectionDisabled().font(.body.monospaced())
                Button(tr("Add")) { Task { if await saveAllow(st.allow + [add.trimmingCharacters(in: .whitespaces)]) { add = "" } } }
                    .disabled(busy || add.trimmingCharacters(in: .whitespaces).isEmpty)
            }
        } header: { Text(tr("Who may write to the assistant")) } footer: {
            Text(tr("A {id}; linking with a code is easier", ["id": tr(spec.idWord)]))
        }
    }

    private func binding(_ key: String) -> Binding<String> {
        Binding(get: { keys[key] ?? "" }, set: { keys[key] = $0 })
    }

    /// `poll`: the 2-second look while a code waits; the code is only in the answer to the link request, so it stays
    /// while it is valid, and a new allowed account means the code was used.
    private func load(poll: Bool = false) async {
        guard let api = store.api else { return }
        do {
            let s = try await api.channel(id)
            if let old = st, old.code != nil {
                if s.allow.count > old.allow.count {
                    store.show(tr("{name} linked.", ["name": name]), undo: nil, reopen: nil)
                    st = s
                } else if (old.until ?? 0) / 1000 > Date().timeIntervalSince1970 {
                    var keep = s
                    keep.code = old.code
                    keep.link = old.link
                    keep.until = old.until
                    st = keep
                } else {
                    st = s
                }
            } else {
                st = s
            }
            error = nil
        } catch {
            if !poll { self.error = error.localizedDescription }
        }
    }

    @discardableResult private func run(_ call: (API) async throws -> ChannelStatus, done: String? = nil) async -> Bool {
        guard let api = store.api else { return false }
        busy = true
        error = nil
        defer { busy = false }
        do {
            st = try await call(api)
            if let done { store.show(done, undo: nil, reopen: nil) }
            return true
        } catch {
            self.error = error.localizedDescription
            return false
        }
    }

    private func connect() async {
        let body = Dictionary(uniqueKeysWithValues: spec.keys.map { ($0.name, (keys[$0.name] ?? "").trimmingCharacters(in: .whitespaces)) })
        if await run({ try await $0.channelSetup(id, body) }, done: tr("{name} connected.", ["name": name])) { keys = [:] }
    }

    @discardableResult private func saveAllow(_ list: [String]) async -> Bool {
        await run({ try await $0.channelAllow(id, list) }, done: tr("Saved who may write to the assistant."))
    }
}
