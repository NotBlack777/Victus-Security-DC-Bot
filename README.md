# Victus Security Bot

Anti-spam-bot trap for Discord. Compromised accounts are drawn to channels that real members never post in — this bot uses those channels as traps. Anyone who posts in a **ban channel** without a **whitelisted role** is soft banned: the message and their last 7 days of spam are deleted, they are banned, and they are immediately unbanned.

Built with Node.js and discord.js v14. Every message is written with Discord **Components V2** (containers, sections, text displays, separators, galleries and file components) and its art is rendered on the fly with `@napi-rs/canvas`. The ping, status, stats, servers and permission panels are one canvas image each, in the shape of a music-player card. The interface is monochrome: no embeds, no accent colours, no emoji. Hierarchy comes from headings, small labels, spacing and separators. No database, no build step — JSON file persistence, ready for FeatherPanel.

---

## What it does

- **Image panels** — `/ping`, `/status`, `/stats`, `/automod`, `!servers` and `/permcheck` render one PNG card: a square mark, an eyebrow, the title, label/value rows and a row of pills. The card is a real image the bot draws, so it looks the same on every phone and desktop.
- **In-Discord help** — `/help` shows the Components V2 command guide: every command grouped, its usage lines and who can run it. A menu switches group, and `/help command:<name>` shows one command in detail.
- **One-command setup** — `/setup` whitelists your staff role, adds the trap channel, posts the sticky panel, sets the log channel and arms the trap, then shows a final check. The role, log channel and arming step are optional.
- **Trap channels** — multiple ban channels; any message there from a member without a whitelisted role triggers a soft ban.
- **Sticky warning panel** — a distinct Components V2 panel with a rendered banner sits at the bottom of the trap channel. A new message deletes it and posts a fresh copy at once (no timer), trap channels included, and a purge brings it back. During a rapid burst only the newest copy is posted. It shows a live "Threats neutralized" counter pill.
- **Trigger modes** — choose what counts as a trap message: every message, links only, images only, or links and images.
- **Soft bans** — DM the user first with recovery steps, ban with `deleteMessageSeconds = 604800` (wipes 7 days of spam server-wide), then unban with up to 3 retries.
- **AutoMod** — independent, off-by-default anti-spam, links, custom bad words, caps, emoji, zalgo, mentions, scam and optional anti-raid modules, with strike escalation, exemptions, Components V2 controls, logs and per-module stats.
- **Raid-safe queue** — catches are processed sequentially with a small delay so hundreds of bots do not exhaust the REST rate limits.
- **Tiered permissions** — Super Owner, Added Owners, Junior Admins (view-only) and everyone else (no access). Every command checks the tier first.
- **Super Owner DM control** — full `!` command set in DMs, no server channel needed.
- **Prefix commands** — set a text prefix per server (for example `vg!`) and run any command as `vg!status`, `vg!toggle on`, and so on.
- **Presence + application status** — the bot's custom status and application description always show `🟢 ON` / `🔴 OFF`, re-applied on startup, reconnect and toggle.
- **Self-healing config** — atomic writes, automatic backup, corruption recovery, deleted roles/channels cleaned up automatically.

---

## AutoMod

AutoMod is disabled by default and does not change the existing trap configuration. Use `/automod status`, `/automod toggle`, and `/automod config` from a server; all configuration replies are private and use custom canvas image cards, with a text-only fallback if rendering is unavailable. `vg!automod ...` uses the same command options and sends its panels to your DMs. The config panel has per-module buttons and a selector. The existing whitelisted roles are exempt globally; each module can also have its own exempt channels and roles.

The module configuration accepts settings by name and value, for example `/automod config module:anti_spam setting:messages value:5`, or `vg!automod config anti_spam messages 5`. Supported settings include `action`, `durationMinutes`, `exemptChannel`, `removeExemptChannel`, `exemptRole`, and `removeExemptRole`; module-specific thresholds are listed by the command response. Configure strike expiry and escalation with `strikeExpiryHours` and `strikeThresholds` (`3:timeout:10,5:softban:60`). Link allowlist operations are under `/automod domains`; custom patterns under `/automod words`. Raid lockdown/slowmode and new-account age are configured under the `raid` module, which remains off until enabled.

The bot needs the **Server Members** and **Message Content** privileged intents. Grant only the moderation permissions for enabled actions: **Manage Messages** to delete, **Moderate Members** to timeout, **Kick Members** to kick, **Ban Members** for bans/7-day soft bans, and **Manage Channels** for raid slowmode. Raid lockdown also needs **Manage Roles** to edit channel permission overwrites. It needs **View Channel** and **Send Messages** in the configured log channel. Role hierarchy is checked before moderation actions; the server owner, Super Owner and members at/above the bot are never actioned.

---

## Requirements

- Node.js **18.20 or newer** (Node 20/22 recommended)
- A Discord application with a bot user
- **Message Content Intent** enabled (required for `!` DM commands and trap message content logs)
- **Server Members Intent** enabled (required for member fetching, hierarchy checks and role whitelists)
- `@napi-rs/canvas` is installed with the other dependencies for the rendered art. Cards use the bundled Inter font in `assets/fonts` (SIL Open Font License), so no installed font is needed. The banners and badges are drawn as vector geometry and need no font at all. If canvas or the font cannot load, the panels fall back to text-only Components V2, send no attachment and never crash.

---

## Quick checklist

Works on a phone. The sections below explain each step.

**Discord**
1. Developer Portal → **New Application**.
2. **Bot** → **Reset Token** → copy it.
3. **Bot** → enable **Server Members Intent** and **Message Content Intent**.
4. **OAuth2** → copy the **Application ID**.
5. Invite the bot (replace `ID`):
   `https://discord.com/api/oauth2/authorize?client_id=ID&permissions=8&scope=bot%20applications.commands`
6. Discord → **Settings → Advanced → Developer Mode** on.
7. Right-click your name → **Copy User ID** (this is `SUPER_OWNER_ID`).

**FeatherPanel**
8. Upload the files (or clone the repo); `package.json` and `index.js` at the server root.
9. Startup command: `node index.js`.
10. Variables tab → add:
    `DISCORD_TOKEN`, `SUPER_OWNER_ID`,
    plus `GUILD_ID` (your server ID) and `INVITE_URL` if you have them.
11. Node **18.20+** (20/22 best). Start the server.
12. Logs must end with `[ready] Startup complete.`

**Verify with /status**
13. In your server type `/status`. Expect:
    - **Trap** 🔴 OFF (correct before arming)
    - **Presence** 🟢/🔴 with ✅
    - **App description** ✅
    - Ban channels, whitelisted roles and log channel show your numbers
14. Configure in one step:
    `/setup trap_channel:#trap-channel staff_role:@YourStaffRole log_channel:#security-logs`
    The role and the log channel are optional. Add `arm:false` to skip the last step.
15. Or arm it later: `/toggle on`.
16. Run `/status` again. Expect:
    - **Trap** 🟢 ON
    - **Presence** 🟢 ON ✅
    - **App description** 🟢 Status: ON ✅
    - **Sticky embed** shows `#your-channel`
17. Post in the trap channel from an alt account.
    Expect: DM, immediate unban, log entry, `/stats` = 1.
18. Set a text prefix if you want one: `/prefix set` with `vg!`.
    Then `vg!status` in a channel does the same as `/status`.

> GitHub Actions secrets stay in GitHub — they never reach FeatherPanel. Put the same values in the panel's variables. `CLIENT_ID` and `CLIENT_SECRET` are not used at all.

---

## Discord setup

1. Open the [Discord Developer Portal](https://discord.com/developers/applications) and create an application.
2. **Bot** tab → copy the token.
3. **Bot** tab → enable:
   - `SERVER MEMBERS INTENT`
   - `MESSAGE CONTENT INTENT`
4. **OAuth2 → General** → copy the **Application ID** for the invite link. The bot reads its own ID at login, so no variable is needed.
5. Invite the bot with Administrator (`permissions=8`):

   ```
   https://discord.com/api/oauth2/authorize?client_id=YOUR_CLIENT_ID&permissions=8&scope=bot%20applications.commands
   ```

6. Enable Developer Mode in Discord (User Settings → Advanced) so you can copy your own user ID, your server ID, role IDs and channel IDs.

---

## Installation

```bash
npm install
cp .env.example .env
```

Edit `.env`:

| Variable         | Required | Purpose                                                                 |
| ---------------- | :------: | ----------------------------------------------------------------------- |
| `DISCORD_TOKEN`  |    yes   | Bot token from the Developer Portal                                     |
| `SUPER_OWNER_ID` |    yes   | Your Discord user ID — full access, cannot be removed, receives warnings |
| `GUILD_ID`       |    no    | Register slash commands instantly in this guild (otherwise global)      |
| `INVITE_URL`     |    no    | Invite link included in the soft-ban DM so users can rejoin             |
| `FORCE_REGISTER` |    no    | `true` sends every command to Discord again; `registration.json` normally makes a later start send nothing |

Start the bot:

```bash
node index.js
```

On first start `config.json` is created with the trap **OFF**.

### Slash command registration

- With `GUILD_ID` set, commands appear in seconds. Global commands (no `GUILD_ID`) can take up to an hour. No bot code can change that.
- All commands go to Discord in **one** bulk request. The bot never sends one request per command.
- A hash of the command set, the scope and the cleared scopes are saved in `registration.json`. If nothing changed, the next start sends **no** Discord request.
- Duplicate scopes (global, other guilds) are cleared in one parallel round.
- Set `FORCE_REGISTER=true` once if a command is missing or was deleted by hand in the Discord UI, then remove it.
- The log shows the cost: `[commands] Registration skipped in 1 ms (900 ms after boot) with 0 Discord request(s).`

---

## Quick start (first five minutes)

Run one command:

```
/setup trap_channel:#trap-channel staff_role:@StaffRole log_channel:#security-logs
```

`staff_role` and `log_channel` are optional. Add `arm:false` to skip the last step and keep the trap as it is. The reply lists every step and a final check.

The same steps one by one:

1. `/whitelist add role:@YourStaffRole` — members with this role are never caught.
2. `/banchannel set channel:#trap-channel` — the honeypot channel(s).
3. `/embed send channel:#trap-channel` — posts the sticky warning panel.
4. `/logchannel set channel:#security-logs` — where catches are logged (recommended).
5. `/toggle on` — arm the trap. Check `/status` and `/stats`.

> Admins and owners are **not** exempt unless their role is whitelisted. Only the bot itself is ignored. Keep a whitelisted staff role so you can maintain the server.

---

## Permission tiers

| Tier             | How it is assigned                        | Access                                                                                   |
| ---------------- | ----------------------------------------- | ---------------------------------------------------------------------------------------- |
| **Super Owner**  | `SUPER_OWNER_ID` in `.env`                | Everything, cannot be removed, receives all warnings by DM                                |
| **Added Owners** | `/owner add`, managed by the Super Owner  | Everything except managing owners/juniors                                                 |
| **Junior Admins**| `/junior add`, managed by the Super Owner | `/whitelist view`, `/banchannel view`, `/logchannel view`, `/stats`, `/status`, `/ping`   |
| **Everyone else**| —                                         | Nothing; ephemeral "No permission."                                                       |

Every command checks the tier before doing anything.

---

## Slash commands

All replies are private (ephemeral for slash commands, DMs for prefix commands) except the trap panel in a trap channel. The trap panel shows only the warning and the live counter: no setting, channel, role or mode. Destructive actions require Confirm/Cancel buttons that only the invoking user can press and expire after 30 seconds.

| Command | Description |
| ------- | ----------- |
| `/help [command]` | Command guide with usage lines and access per command. Pick a group from the menu, or name one command |
| `/setup <trap_channel> [staff_role] [log_channel] [arm]` | Run the five setup steps in one command and show a final check. `staff_role` and `log_channel` are optional; `arm` defaults to true |
| `/whitelist add <role>` | Whitelist a role (no duplicates; deleted roles auto-cleaned) |
| `/whitelist remove <role>` | Remove a whitelisted role; confirm required before clearing the last one |
| `/whitelist view` | List whitelisted roles |
| `/banchannel set <channel>` | Add a trap channel |
| `/banchannel remove <channel>` | Remove a trap channel; confirm required before removing the last one |
| `/banchannel view` | List trap channels |
| `/embed send <channel>` | Send the sticky trap embed and track it |
| `/embed remove` | Delete the embed and stop sticky behaviour (confirm) |
| `/embed view` | Show the tracked embed state |
| `/toggle on\|off` | Master switch. Runs the permission check when enabled |
| `/status` | ON/OFF, presence match, app description match, uptime, counts — with a **Resync** button |
| `/ping` | API/WebSocket latency, memory, CPU, uptime, Node and discord.js versions, server count, platform |
| `/stats` | All-time, today, this week, last 5 caught accounts |
| `/resetstats` | Set every counter back to zero (confirm first) |
| `/prefix set\|remove\|view <prefix>` | Turn text prefix commands on, off, or show the current prefix |
| `/triggermode set\|view <mode>` | Choose what triggers the trap: `all`, `links`, `media` or `links_media` |
| `/logchannel set <channel>` | Where catch logs are sent |
| `/logchannel remove` | Stop logging catches |
| `/logchannel view` | Show the log channel |
| `/owner add\|remove\|list <user>` | Manage Added Owners (Super Owner only) |
| `/junior add\|remove\|list <user>` | Manage Junior Admins (Super Owner only) |
| `/permcheck` | Permission + hierarchy check, DM'd to the invoking user |

---

## Prefix commands

Discord shows one command list, and some people prefer typed commands. With a prefix set for the server, any command also works as text.

1. `/prefix set` with `vg!` (1 to 8 characters, no spaces, cannot start with `/`).
2. In any channel type `vg!status`, `vg!stats`, `vg!toggle on`, `vg!whitelist view`, and so on.
3. `/prefix view` shows the current prefix. `/prefix remove` turns prefix commands off.

Rules:

- Only members with the needed tier can run a prefix command. Everyone else gets a private "No permission." DM.
- Mentions and IDs both work: `vg!whitelist add @Staff` and `vg!whitelist add 234567890123456789`.
- Prefix replies are private: every result, error and permission warning goes to the author's DMs. Nothing is posted in the server channel.
- A message in a trap channel still triggers the trap. The trap wins over a prefix command there.
- Unknown prefix commands get an error DM, so a typo is visible only to the author.

The prefix is stored per server in `config.json`.

---

## Trigger modes

By default every message in a ban channel triggers a soft ban. Use `/triggermode set` (or `!triggermode set`) to narrow this:

| Mode | Triggers on |
| ---- | ----------- |
| `all` | Every message (default) |
| `links` | Messages with a link, a `discord.gg` invite or a link preview |
| `media` | Messages with an image attachment or an image preview |
| `links_media` | Messages with a link or an image |

Messages that do not match the mode are ignored: nothing is deleted and the author is not removed. Whitelisted roles, the server owner and role hierarchy checks still apply after the mode check. The sticky panel shows the active rule.

---

---

## Super Owner DM commands

Send the bot a DM starting with `!`. Every command is Super Owner only, except `!preview`, which Added Owners may also use. Anyone without a tier is ignored silently.

Commands that act on a server take an optional trailing `[guildId]`. With one server it is chosen automatically; with several, the bot replies with a numbered list and waits 30 seconds for a number. All of these reuse the same code as the slash commands.

```
!help
!servers
!ping
!preview
!status [guildId]
!stats [guildId]
!stats reset [guildId]
!resetstats [guildId]
!prefix set|remove|view <prefix> [guildId]
!toggle on|off [guildId]
!whitelist add|remove|view <roleId> [guildId]
!banchannel set|remove|view <channelId> [guildId]
!triggermode set|view <mode> [guildId]
!logchannel set|remove|view <channelId> [guildId]
!embed send|remove <channelId> [guildId]
!owner add|remove|list <userId>
!junior add|remove|list <userId>
!permcheck [guildId]
!leave <guildId>
!config export
!resync [guildId]
```

Confirmation prompts in DMs follow the same rules as the buttons: reply `confirm` or `cancel` within 30 seconds.

---

## Soft ban flow

1. Message appears in a ban channel while the trap is ON and the author has no whitelisted role.
2. Safety checks — skip and log a warning if:
   - the member cannot be fetched,
   - the author is the server owner,
   - the author's top role is at or above the bot's top role,
   - `member.bannable` is `false`.
3. **DM first** — explains the trap, warns the account may be compromised, and tells them to change the password, enable 2FA, remove suspicious apps/authorizations, and rejoin (with `INVITE_URL` if set). Closed DMs are ignored.
4. **Ban** with `deleteMessageSeconds = 604800`, wiping 7 days of spam across every channel.
5. **Immediate unban** (the soft ban), retried up to 3 times with delays. If it still fails the error is logged loudly and the Super Owner is DM'd.
6. Counters increment, the recent list updates (last 50), the sticky panel counter is edited, and the log entry is sent.
7. Every catch goes through a serial queue with delays so raids stay under rate limits.

Log entries contain: user mention and ID, account creation date/age, join date, truncated message content, attachments/links, channel, time, and result (banned, DM sent/failed, unban success/fail).

---

## Permissions and hierarchy

The bot is intended to run with **Administrator** (`permissions=8`). The permission check treats Ban Members, Manage Messages, View Channel, Send Messages and Read Message History as satisfied when Administrator is present.

Administrator does **not** override role hierarchy. The bot's highest role must be above the roles of members it needs to ban; members at or above the bot are reported as skipped. The check runs:

- on startup,
- when the bot joins a guild,
- on `/toggle on`.

Warnings are sent **only** to the Super Owner by DM — never to a server channel. If the DM fails, the console prints the report.

---

## Data and persistence

`config.json` holds everything:

```jsonc
{
  "version": 1,
  "global": { "owners": [], "juniors": [] },
  "guilds": {
    "123456789012345678": {
      "whitelistRoles": ["234567890123456789"],
      "banChannels": ["345678901234567890"],
      "logChannelId": "456789012345678901",
      "embedChannelId": "345678901234567890",
      "embedMessageId": "567890123456789012",
      "prefix": "vg!",
      "enabled": false,
      "stats": {
        "totalCaught": 0,
        "daily": { "2026-12-08": 0 },
        "recent": []
      },
      "createdAt": "...",
      "updatedAt": "..."
    }
  }
}
```

- Writes are **atomic** (temp file + rename).
- Before each write the previous file is copied to `config.backup.json`.
- On startup the shape is validated and missing fields are filled with defaults.
- If `config.json` is missing or corrupted, the backup is loaded; if that fails too, the bot starts with safe defaults (trap **OFF**) and DMs the Super Owner.
- Deleted roles and channels are removed from the config automatically when viewed or when the permission check runs.
- `SIGINT` / `SIGTERM` save the config and close the gateway connection before exit, so pm2 or systemd restarts lose nothing.
- Log lines carry an ISO timestamp, a level and a tag (`2026-12-09T10:00:00.000Z INFO  [trap] …`). Set `LOG_LEVEL=debug` for more detail. Bot tokens are redacted if an error ever contains one.

`config.json`, `config.backup.json` and `registration.json` are ignored by Git; `.env` is ignored as well. Use `!config export` to download a copy from Discord.

---

## FeatherPanel hosting

1. Upload the project (or clone the repository) so `package.json` and `index.js` are in the server directory.
2. Set the startup command to `node index.js` (the included `npm start` does the same).
3. Add the environment variables from `.env.example` in the panel's **Startup / Variables** section. Do not upload `.env` unless the panel expects a file.
4. Install dependencies (`npm install`) — the panel usually does this automatically.
5. Use Node.js 18.20+ (Node 20/22 recommended).
6. Make sure the server directory is **writable** so `config.json` and `config.backup.json` can be created and replaced atomically.
7. Do not enable a process manager option that strips the `Message Content` intent — intents are configured in the bot code and the Developer Portal.

The bot needs no inbound ports and opens no web server.

---

## Troubleshooting

| Symptom | Fix |
| ------- | --- |
| Slash commands do not appear | Set `GUILD_ID` for instant registration; without it global commands can take up to an hour. Re-invite with the `applications.commands` scope. |
| A command appears twice | Startup registers commands in one scope and clears the other. Restart the bot once and refresh Discord (Ctrl+R). |
| A command is missing after a change | `registration.json` still holds the old hash. Set `FORCE_REGISTER=true`, restart once, then remove it. |
| Prefix command does nothing | Check `/prefix view`. The prefix must match exactly and the author needs a permission tier. |
| "Missing Access" / commands do nothing | The bot needs Administrator, or the individual permissions listed above, in the trap channels. Run `/permcheck`. |
| Trap does not ban anyone | The trap must be **ON** (`/toggle on`), the channel must be a ban channel, and the author must not have a whitelisted role. Check the log channel for "skipped" entries. |
| Bans fail for some members | Role hierarchy: move the bot's highest role above those members. Administrator does not bypass hierarchy. |
| DM commands ignored | Only the `SUPER_OWNER_ID` account is served, and only via direct messages. Message Content Intent must be enabled. |
| Application description shows ❌ in `/status` | Discord rate limits description edits. Press **Resync** later; presence is always applied instantly. |
| `config.json` keeps resetting | The panel directory is not writable, or the process cannot rename files. Enable persistent storage. |
| Startup exits immediately | `DISCORD_TOKEN` or `SUPER_OWNER_ID` is missing. Check the panel's environment variables. |

---

## Project layout

```
index.js                 entry point, intents/partials, module loading, login, failsafes
commands/                slash commands (help, setup, whitelist, banchannel, embed, toggle,
                         status, ping, stats, resetstats, prefix, logchannel, owner,
                         junior, permcheck, triggermode)
events/                  ready, interactionCreate, messageCreate, guildCreate,
                         messageDelete, error
utils/
  actions.js             shared logic used by slash and DM commands
  config.js              atomic JSON persistence, validation, backup, counters
  dmCommands.js          Super Owner DM command handler
  prefixCommands.js      text prefix commands (runs the same command modules)
  ui.js                  all Components V2 layouts (trap, status, ping, stats, logs, help)
  help.js               command catalog and grouping for /help
  theme.js               neutral design tokens (paper, ink, muted, hairline)
  banner.js              canvas-rendered banners, badges and state marks
  card.js                canvas information cards (ping, status, stats and more)
assets/fonts/            bundled Inter font for the cards (SIL OFL)
  permissions.js         permission + role hierarchy checks, owner DM reports
  presence.js            presence and application description sync
  sticky.js              sticky trap embed maintenance
  trap.js                soft ban pipeline, queue, logging
  queue.js               serial task queue with delay
  register.js            slash command registration (one bulk request, saved hash, parallel clears)
  resolve.js             snowflake validation and entity resolution
  tiers.js               permission tier resolution
  notify.js              Super Owner DM with console fallback
  confirm.js             Confirm/Cancel buttons for slash commands
  components.js          status resync button
  format.js              text/time/size formatting helpers
  system.js              latency, memory and CPU sampling
scripts/check.js         offline self-check (npm run check)
```

---

## Self-check

```bash
npm run check
```

Every message the bot sends goes through one shared builder (`ui.basePanel` + `ui.message`) that sets the Components V2 flag, keeps a 3900 character budget so Discord never rejects a long panel, and never adds `content`, `embeds` or an accent colour. `ui.validatePayload` checks a payload against the Components V2 limits: the V2 flag, no accent colour, no emoji, the component count, the action-row and select rules, and the button and option string lengths. The self-check builds every exported panel builder, the trap panel and the sticky edit payload, and fails on any builder that throws or any payload that breaks a limit. All panels live in `utils/ui.js`, so the design is tweaked in one file.

Runs offline: loads every module, validates command definitions, checks that every exported panel builder and every command/DM reply is a valid Components V2 payload, proves the wordmark is drawn without a font, proves the art returns no attachment when canvas is missing, checks that a card renders as a PNG with drawn text and that it comes from the cache, scans for leftover embed or plain-text replies, accent colours and emoji, checks that the public trap panel hides every setting, checks that prefix replies never reach a channel, exercises config persistence and corruption handling, whitelist/ban channel/log channel actions, counters and the counter reset, prefix set/view/remove and a prefix message through the command adapter, the `/setup` wizard with and without the optional steps, the `/help` guide with the group menu and the home button, the full missing-permission-safe soft ban path against mocks, tier resolution, embed rendering, the sticky reposts and the serial queue. No Discord token is required.
