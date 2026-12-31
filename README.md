<p align="center">
  <img src="docs/assets/zorvo-icon.png" alt="" width="112" height="112">
</p>

<h1 align="center">Zorvo</h1>

<p align="center">
  <strong>Every coding agent. One desktop.</strong><br>
  A free, open-source Mac app for Claude Code, Codex, Qwen Code, Antigravity and the other agents in the
  <a href="https://agentclientprotocol.com">ACP registry</a>.
</p>

<p align="center">
  <a href="https://github.com/zakyirsyaad/zorvo/releases/latest"><img src="https://img.shields.io/github/v/release/zakyirsyaad/zorvo?label=latest" alt="Latest release"></a>
  <a href="https://github.com/zakyirsyaad/zorvo/releases"><img src="https://img.shields.io/github/downloads/zakyirsyaad/zorvo/Zorvo-mac.dmg?label=downloads" alt="Downloads of Zorvo-mac.dmg, all releases"></a>
  <img src="https://img.shields.io/badge/macOS-Apple%20Silicon%20%7C%20Intel-lightgrey" alt="macOS on Apple Silicon or Intel">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache%202.0-lightgrey" alt="Apache License 2.0"></a>
</p>

<p align="center">
  <a href="https://github.com/zakyirsyaad/zorvo/releases/latest/download/Zorvo-mac.dmg"><strong>Download for Mac</strong></a>
  ·
  <a href="https://ai.zorvolabs.xyz">Website</a>
  ·
  <a href="https://ai.zorvolabs.xyz/docs/">Docs</a>
  ·
  <a href="CHANGELOG.md">Changelog</a>
  ·
  <a href="https://discord.gg/Nrfp5gUgdp">Discord</a>
  ·
  <a href="https://github.com/zakyirsyaad/zorvo/issues/new/choose">Report a problem</a>
</p>

<p align="center">
  <img src="docs/assets/screenshot-compare.png" alt="Three agents given the same prompt in Zorvo. Claude Agent, Codex and Qwen Code each have a card with the files they changed, their last message, and Open and Pick buttons." width="880">
</p>

Zorvo runs the coding agents you already use, each in a chat with its own
models, modes and slash commands. Send one prompt to several agents and keep the
result you like, have one agent review another's work, and read every change
before you commit it. Agents sign in with their own tools, and your sessions
stay on your Mac.

## Quick start

1. [Download **Zorvo-mac.dmg**](https://github.com/zakyirsyaad/zorvo/releases/latest/download/Zorvo-mac.dmg)
   and drag Zorvo into **Applications**.
2. Open Zorvo. macOS asks once whether to open an app you downloaded from the
   internet: click **Open**.
3. Tick the agents you'll use and press **Install** next to any that are not on
   your Mac. Pick a project folder and press **Start**.
4. Type your first message. If the agent needs you to sign in, the session
   shows how before you send.

The [quickstart guide](https://ai.zorvolabs.xyz/docs/quickstart/) walks through a
first session.

## What you can do

### Compare agents on one prompt

In a git repository, press **Compare** in a new session, add up to four agents
and choose each one's model. Each agent works in its own git worktree, so they
never touch each other's files. A card per agent shows how its turn is going, what it
changed and what it said last. **Pick** keeps one; the others stop and are
archived, and their worktrees stay. Each agent uses its own quota.
[How comparing works](https://ai.zorvolabs.xyz/docs/compare/)

### Let agents work together

- **Hand over a task.** Start a message with `@Codex` and the task, or ask in
  plain words: "then have Qwen Code review it". The other agent works in its own
  session and its answer comes back as a report.
- **You allow it first.** The first time an agent asks to hand off work, a card
  shows who asks, which agent the task is for, the folder and the task.
- **Switch agents mid-conversation.** Pick another agent in the composer, and
  your next message opens a session with it that carries the conversation so far.

[How delegating works](https://ai.zorvolabs.xyz/docs/delegate/)

### See what an agent does

<p align="center">
  <img src="docs/assets/screenshot-chat.png" alt="A Codex session in Zorvo. The chat shows the file it read, the diff of its edit and the command it ran. A card beside the chat lists the changes, files and branch." width="820">
</p>

- **Approve its actions.** Permission requests and questions appear in the chat.
  Every new session starts in the safest mode its agent offers.
- **Follow the work.** Edits, commands, subagents and background tasks show as
  they happen. The Activity tab also lists files git says changed that the agent
  did not report.
- **Know when it is stuck.** Zorvo says so when an agent's requests fail or it
  goes quiet, and **End agent** ends one that ignores **Stop**.
- **Queue the next message** while the agent works. Closing the window keeps
  your agents working; click the Dock icon to bring it back.

### Review and ship the changes

<p align="center">
  <img src="docs/assets/screenshot-review.png" alt="The full diff review in Zorvo: changed files on the left, the diff of Checkout.tsx on the right, and a comment under line 23." width="820">
</p>

- **Comment on lines.** Leave comments on a diff, add them to your message and
  send. The agent gets each one with its file, its line and the line itself.
- **Commit what you choose.** Tick files in the Changes tab, or discard one.
- **Take the next step.** After a turn that changed files, buttons such as
  **Commit**, **Push** and **Create PR** ask the agent to do it with its own
  tools.
- **Follow pull requests** and their checks, read with your own `gh`.
- **Go back.** **Rewind** returns the conversation to an earlier message, and
  **Rewind + files** also restores the files the agent reported changing.
  **Fork** starts a new session from any reply.

[How reviewing works](https://ai.zorvolabs.xyz/docs/review/)

### Make things you can look at

Ask an agent for something visual, and it shows beside the chat or in the reply:

| Ask for | You get |
|---|---|
| A report, chart or prototype | A web page with versions. Comment on any part of it, and export it as one HTML file. |
| A flow, or variants of a screen | A canvas of artboards. **Pick** a variant, or ask the agent to **Build this**. |
| A quick diagram | A picture inside the reply, which you can save as SVG, HTML or PNG. |
| A video or motion graphics | A preview with a play head, and an MP4 rendered on your Mac. |
| A design system | Tokens, components and a brand book in your repository, which agents read before they design. |

[How pages and canvases work](https://ai.zorvolabs.xyz/docs/output/)

<details>
<summary><strong>More in the app</strong></summary>

- **Terminal.** A shell in the session's folder, with a tab per shell. **Run**
  on a command in a reply sends it there, and an agent can read what your
  terminal shows.
- **Browser.** Pages open beside the chat in a WebKit view of their own. An
  agent asks before it uses the browser, and asks again before it uploads a
  file.
- **Files.** Changed files and lines are marked. Markdown, JSON, YAML, CSV,
  Word documents, images, PDFs and videos open in place. Select lines to add
  them to your message.
- **Context.** See how full the agent's context is, what the session cost and
  how it grew turn by turn. Qwen Code reports what fills it; for other agents
  Zorvo estimates and marks each value with ~.
- **Worktrees.** Give a session its own git worktree on an `agent/<title>`
  branch.
- **Earlier sessions.** Continue one you started in an agent's own CLI, when
  the agent can list its sessions.
- **Composer.** Mention files with `@`, run the agent's commands with `/`, drop
  files onto the window or paste a screenshot.
- **Sidebar.** Sessions are grouped by folder, and each row says what its agent
  is doing. Rename, pin, archive or open a session in its own window.
- **Computer use (off until you turn it on).** An agent can look at windows of
  the Mac apps you allow. It cannot click or type in them.

| Shortcut | Action |
|---|---|
| <kbd>⌘</kbd> <kbd>N</kbd> | New session |
| <kbd>⌘</kbd> <kbd>K</kbd> | Search sessions |
| <kbd>⌘</kbd> <kbd>B</kbd> | Show or hide the sidebar |
| <kbd>⌘</kbd> <kbd>⇧</kbd> <kbd>I</kbd> | Open or close the inspector |
| <kbd>⌘</kbd> <kbd>.</kbd> | Stop the agent's turn |
| <kbd>⌘</kbd> <kbd>[</kbd> and <kbd>⌘</kbd> <kbd>]</kbd> | Back and forward |
| <kbd>⌘</kbd> <kbd>,</kbd> | Settings |

</details>

## Supported agents

**Claude Code** (listed as Claude Agent), **Codex** and **Qwen Code** are on by
default, along with any registry agent already installed on your Mac. Add the
others, such as Antigravity, OpenCode or Pi, from **Settings → Agents**.

Zorvo lists every agent in the [ACP registry](https://agentclientprotocol.com)
and runs the ones it can verify: a download needs a published SHA-256 checksum,
and a package must be pinned to one version. The rest appear under **Not
available**, with the reason. New versions are offered as soon as the registry
lists them, and you choose when to update.

What an agent can do depends on the agent. For example, a session continues
after a restart when its agent can resume or reload it; one that cannot says so.
[More about agents](https://ai.zorvolabs.xyz/docs/agents/)

## Requirements

- **A Mac** with Apple Silicon or Intel.
- **An account with at least one agent.** You sign in from Zorvo, or once in a
  terminal:

  | Agent | In Zorvo | In a terminal |
  |---|---|---|
  | Claude Code | The sign-in panel | `claude`, then `/login` |
  | Codex | The sign-in panel | `codex login` |
  | Qwen Code | **Open setup in terminal** in a new session | `qwen` |

- **Node.js 22 or newer** for agents that come as npm packages, such as the
  three above. If yours is missing or older, Zorvo installs its own copy when
  you install such an agent.
- **Optional: the [GitHub CLI](https://cli.github.com)**, for pull requests and
  their checks. **Settings → GitHub** connects it.

Zorvo reads your login shell's environment, so it finds what your terminal
finds. If you install an agent while Zorvo runs, click **Check again** in
**Settings → Agents**.

## Install

Download [**Zorvo-mac.dmg**](https://github.com/zakyirsyaad/zorvo/releases/latest/download/Zorvo-mac.dmg),
open it and drag **Zorvo** into **Applications**. One file works on both Apple
Silicon and Intel Macs. Or install it with [Homebrew](https://brew.sh):

```bash
brew install --cask zakyirsyaad/tap/zorvo
```

The Homebrew version can be behind the latest release. Zorvo then offers the
update itself when you open it.

### Open Zorvo the first time

Zorvo is signed with a Developer ID and notarized by Apple. The first time you
open it, macOS asks whether to open an app you downloaded from the internet.
Click **Open**; from then on it opens without asking.

### Check your download

Each release lists the SHA-256 checksum of its DMG in `SHA256SUMS.txt`.
Download it into the folder with the DMG, then run this in that folder:

```bash
shasum -a 256 -c SHA256SUMS.txt --ignore-missing
```

`Zorvo-mac.dmg: OK` means you have the exact file the release published. Only
download Zorvo from this repository's
[releases](https://github.com/zakyirsyaad/zorvo/releases).

### Update

When a newer version exists, a card in the window says "Zorvo X.Y.Z is ready".
**Update & restart** downloads it, checks its signature, installs it and opens
Zorvo again. Your sessions are kept, but agents that are working stop and open
terminals end; the card says how many. **Later** hides the card until you next
start Zorvo, and **Settings → General** has **Check now**.

### Uninstall

Quit Zorvo and move it from Applications to the Trash. To remove your data as
well, delete `~/Library/Application Support/xyz.zorvo.desktop/`. It holds your
sessions, their worktrees and the agents Zorvo installed.

<details>
<summary><strong>Coming from an older version, or from Agent Desktop</strong></summary>

- **From 0.14.0 or earlier.** Zorvo is signed since 0.14.1, so macOS treats the
  update as a new app once and may ask again for access to your folders. Later
  updates keep your permissions.
- **From before 0.6.0.** Those copies cannot update themselves. Download the
  newest DMG and replace Zorvo in Applications.
- **To open a version before 0.14.1**, which macOS blocks: open it once, then go
  to **System Settings → Privacy & Security** and click **Open Anyway**.
- **From Agent Desktop**, Zorvo's old name. Zorvo installs next to it and copies
  its sessions on first launch. Then delete Agent Desktop: both apps share the
  old sessions' worktrees, so deleting a session in one would remove its
  worktree in the other. macOS asks again for notification and folder
  permissions.

</details>

## Privacy and your data

- **No telemetry.** Zorvo sends nothing about you or your work anywhere.
- **Your keys stay with the agents.** Zorvo never asks for or stores API keys or
  tokens. Agents sign in with their own tools and talk to their own services, as
  they do in a terminal.
- **Your data stays on your Mac.** Sessions and transcripts are stored in
  `~/Library/Application Support/xyz.zorvo.desktop/`, and session worktrees in
  `worktrees/` there.
- **Only the folders you open.** Zorvo reads and runs commands only in folders
  you opened in the app.
- **GitHub stays in your `gh`.** Zorvo reads your login and name from it to show
  them in the app. It stores neither, and never reads or keeps a token.

### What Zorvo connects to

Outside the pages you or an agent open, Zorvo itself contacts only these hosts:

| Host | When |
|---|---|
| `cdn.agentclientprotocol.com` | To list agents, their versions and their logos |
| An agent's download URLs from the registry | When you install an agent that comes as a program |
| `nodejs.org` | When you install an agent that needs Node.js and yours is missing or older than 22 |
| `uv`'s releases on GitHub | When you install an agent that runs with `uvx` and you have no `uvx` |
| `github.com/zakyirsyaad/zorvo` | Shortly after Zorvo starts, then about once a day, to ask whether a newer Zorvo exists |
| `api.github.com` | To download an update when you click **Update & restart** |

GitHub sends the last two on to its download host, today
`release-assets.githubusercontent.com`. The update check sends no information
about you or your work.

No agent, runtime or Zorvo update downloads until you click **Install**,
**Update** or **Update & restart**, with one exception: an agent you have already used whose npm package
is not in Zorvo's folder yet is installed once when Zorvo opens. Programs and
runtimes are checked against a SHA-256 hash pinned in advance, npm packages are
installed at the exact version the registry pins, and a Zorvo update must be
signed with the key built into Zorvo.

Your agents, the `npm` and `uvx` that install or run them, and your `gh` make
their own requests to their own services.

<details>
<summary><strong>What pages, pictures, videos and the browser can reach</strong></summary>

- **A page an agent shows you** runs in a part of the window of its own. It
  cannot call Zorvo, read your files, keep data or open any address but its own.
  It may load scripts from `cdnjs.cloudflare.com`, `cdn.jsdelivr.net`,
  `unpkg.com`, `cdn.tailwindcss.com` and `code.jquery.com`, and fonts from
  Google Fonts (`fonts.googleapis.com`, `fonts.gstatic.com`), only when the page
  asks for them. Those hosts see that a file was asked for, as any website's
  would. Pages are stored on your Mac and deleted with their session. A page you **Export** is an
  ordinary HTML file with none of these limits.
- **A canvas** has the same limits, plus the files in its own folder. It stays
  in your project; Zorvo keeps a list of the canvases a session showed and
  pictures of their artboards, and removes a picture no canvas has used for 30
  days.
- **A design system** may load the Google Fonts its tokens name, and React from
  `cdn.jsdelivr.net` for its component previews. That includes a system that
  came with a cloned repository. Zorvo checks whether the code it was made from
  changed with your own `git`, read-only.
- **A picture in a reply** reaches no host. Zorvo removes scripts and links from
  it and draws it in a frame that cannot run code or load anything.
- **A video** is rendered on your Mac and stays in the composition's `out/`
  folder. A composition may load the same script and font hosts as a page. When
  an agent uses Remotion instead, the agent downloads it and a headless Chrome
  from its own shell.
- **The Browser tab** loads the pages you or your agent choose. The address bar
  takes web addresses only and sends nothing to a search provider. Each session
  keeps its own cookies and site data, in memory only. The last 30 pages opened
  are listed in a file on your Mac until you choose **Clear history** in the
  browser's menu. An agent needs your permission for the session, and each file
  upload asks again, names the files and the site, and takes only files from the
  session's folder, at most 5 MB at once. An agent you allow can read the page,
  and the snapshots it gets leave out password and other sensitive autofill
  values. Downloads, page capture and automatic popups are blocked.

</details>

<details>
<summary><strong>What agents can start, and what Rewind stores</strong></summary>

- **Tasks for other agents.** After **Allow for this session**, that session's
  agent can give further tasks without asking, until you quit Zorvo or choose
  **Stop allowing delegation** in the session's menu. Opening a session in
  another folder Zorvo knows asks every time. At most four sessions and helpers
  an agent started work at once. **Settings → Agents** turns all of this off.
- **Apps on your Mac.** Computer use is off until you turn it on. You choose the
  apps for each session, and what an agent sees goes to its model provider.
- **Rewind's snapshots.** Before each turn Zorvo records the files git does not
  ignore in your repository's own git objects, leaving out untracked files over
  5 MB. Your index, branch and stash are not touched.

</details>

## Troubleshooting

| Problem | What to try |
|---|---|
| macOS blocks Zorvo on first open | Zorvo 0.14.1 and later only asks once, with **Open**. A copy macOS still blocks is an older version, or did not come from this repository's [releases](https://github.com/zakyirsyaad/zorvo/releases). |
| An agent shows as not installed | Click **Install** next to it in **Settings → Agents**. If you installed it yourself, click **Check again**. |
| "Sign in to *agent*" | Use a method the panel offers, or sign in once in a terminal (see [Requirements](#requirements)). If you set a key in `~/.zshrc`, click **Check again**: Zorvo reads your shell's settings again. Your message waits and is sent once you are signed in. |
| GLM Agent asks you to sign in, or reads **Not checked yet** | Export `Z_AI_API_KEY` in `~/.zshrc`, or run the agent's own setup, then click **Check again**. Zorvo only checks that the variable is set, never its value. |
| An agent's row says **Installing** after an update | Zorvo installs the package of each agent you have used, once, in the background. The agent can start when the row stops saying Installing. |
| The welcome screen says "Zorvo could not read your agents" | Press **Check again**. If it keeps failing, check that a new terminal window opens without errors, then quit and reopen Zorvo. |
| The agent stays on **Working…** | If Zorvo says the agent's requests failed, the cause is usually its account, such as a used-up quota. Check it in the agent's own CLI, click **Stop** and send your message again. |
| The agent keeps working after **Stop** | After ten seconds the chat offers **End agent**, which ends its process. You can continue the session afterwards. |
| No pull request status | Open **Settings → GitHub** and click **Connect**, or install `gh` first. A repository without a GitHub remote has none to show. |
| "is not in the last commit, so a worktree would not have it" | A worktree checks out the last commit. Commit the folder first, or pick a branch instead of **New worktree**. |
| **Update & restart** fails with a read-only message | A copy that runs from the disk image cannot update itself. Drag it into Applications and open it from there. |

Still stuck? [Open an issue](https://github.com/zakyirsyaad/zorvo/issues/new/choose)
with your Zorvo version, shown in **Settings → General**, or ask on
[Discord](https://discord.gg/Nrfp5gUgdp).

## Questions

**Is Zorvo free?** Yes. It is free and open source under the Apache License 2.0.
Your agents run on your own accounts with their makers.

**Does Zorvo need my API keys?** No. Each agent signs in with its own tools, and
Zorvo never asks for or stores keys or tokens.

**Does it work on Windows or Linux?** Not yet. Zorvo is a Mac app for now.

**Which agent should I start with?** The one you already use. Zorvo shows each
agent's own models and modes, so it works the way that agent does, next to the
others.

## Contributing

Zorvo is a Tauri 2 app with a React frontend and a Rust backend.

- [CONTRIBUTING.md](CONTRIBUTING.md) covers setting up and sending a change.
- [docs/development.md](docs/development.md) covers how Zorvo works, its checks
  and its releases.
- The [feedback form](https://github.com/zakyirsyaad/zorvo/issues/new?template=feedback.yml)
  asks whether you still use Zorvo and what got in your way. Short answers are
  fine.
- Report a security problem privately, as described in
  [SECURITY.md](SECURITY.md), and never paste keys or tokens into an issue.

NEAR hackathon judges: start with [docs/hackathon/README.md](docs/hackathon/README.md).
The submitted state is the tag
[`hackathon-submission`](https://github.com/zakyirsyaad/zorvo/tree/hackathon-submission).
The author's one other submission, [Foundling](https://github.com/zakyirsyaad/foundling),
shares no code, contract or service with Zorvo. The submitted Private mode was
removed after v0.29.3.

## License

Zorvo is open source under the [Apache License 2.0](LICENSE).
The license does not cover the Zorvo name or logo.
