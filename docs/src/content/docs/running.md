---
title: Running omp-web
description: "Start the fleet with omp-web, choose its port and binding, set the browser origin behind a reverse proxy, and how sessions dial out, resume and run standalone."
---

`omp-web` runs the fleet in one process: registry, session lifecycle, and the web UI, on one port. The split form runs the two halves as separate processes: the control plane alone, and a UI process that serves the web UI and proxies its API calls to the control plane.

```sh
omp-web [--port n] [--no-open]                       # control plane + UI on http://localhost:4722
omp-web control [--port n]                           # split: control plane only, no UI (default 4722)
omp-web ui [--port n] [--control-port n] [--no-open] # split: UI on 4723, proxying to the control plane on 4722
```

Everything binds loopback (127.0.0.1) by default; expose the UI port through your own reverse proxy (for example `tailscale serve` or NetBird). Bare `omp-web` and `omp-web ui` open the UI in your browser once it is up, but only when run from an interactive local terminal (stdin and stdout TTYs, none of the agent or CI variables `CI`, `CLAUDECODE`, `OMPCODE`, `GEMINI_CLI`, `CODEX_SANDBOX` set, and a display on Linux); scripts, agents (even under a PTY), and service managers never open one, and `--no-open` opts out. `--port` selects the listen port; `OMP_FLEET_PORT` selects the default control-plane port. Startup prints one line, `omp-web listening on http://localhost:<port> (<N> sessions)` (`omp-web control listening on …` and `omp-web ui listening on … (control :<port>)` for the split form), then only warnings and errors; `--verbose` adds the state and config paths and every lifecycle event.

## Browser origin

Behind a reverse proxy, the proxy must set the browser origin: the public origin browsers use, passed as `--browser-origin`, env `OMP_FLEET_BROWSER_ORIGIN`, or the config `browserOrigin` key. Set the same value on `omp-web` (or `omp-web control`) and on `omp-web ui`. Without it the fleet refuses a browser Origin that is neither loopback nor that origin, so the UI's mutations fail. Clients that send a request body must set `Content-Type: application/json`; any other media type is refused with 415, so scripts and other HTTP clients need to set it explicitly.

## Trusted proxies

A proxy listed in `trustedProxies` must append the connecting client to `X-Forwarded-For` (or overwrite the header); the fleet reads the header right to left and takes the first hop that is not a trusted proxy. A proxy that forwards a client-supplied `X-Forwarded-For` unchanged lets that client claim any address, including loopback, which skips sign-in.

## Sessions dial out

Sessions dial out: each session process connects to the control plane over the callback pair (one WebSocket, `/callback/ws`; a reverse proxy in front of the control plane must pass the WebSocket upgrade), and the control plane never opens a connection into a session. Sessions behind NAT, in a sandbox, or in a Kubernetes pod with no inbound traffic work the same way. Ctrl+C on `omp-web` or `omp-web control` stops the control plane only; sessions keep running, including a turn in progress, and redial the next control plane with the same credential. Restart the control plane on the same port: a session keeps dialing the address it was given. After a restart, entries show `reconnecting`, then `ready` once their session redials; one that has not redialed within 45 seconds is shown `asleep`. A session with no control plane for 10 minutes (`--control-grace`, or `OMP_SESSION_CONTROL_GRACE`; `0` disables) shuts itself down gracefully, and one whose credential the fleet rejects (revoked, or superseded by a newer generation) shuts down at once. A spawned session that is asleep wakes on attach or prompt, resuming its last transcript; if the previous process is still alive somewhere (for example dialing an old port), the wake fails with "locked by another omp-session" until that process exits or is stopped. `omp-web stop <selector>` asks a session to shut down, terminates a local one, and revokes its credential.

## Resuming a session file

A `--resume` session file that is missing exits 78 before bind (`omp-session: --resume <file>: session file not found`) and is never created. The fleet passes plain `--resume` only for a file the session has reported persisted, so a transcript that was written and later deleted fails with 78 and its row parks asleep with that reason. A file the fleet never saw persisted (a session that had no messages yet) relaunches with `--resume <file> --resume-unwritten`, which adopts that path as the same not-yet-written session. An explicitly picked file always resumes strictly. A picked file whose conversation went on in a newer sibling, because another process held it or it was replaced, opens that copy instead (the SDK's `findSessionContinuation`), so the resume never revives the transcript from before the move; the resume picker marks such a row `continued`. A transcript that exists but cannot be restored exits 78 instead of starting empty; its row stays asleep with the session's reason and is never restarted. A provider-managed clone wake resumes the same way through `OMP_SESSION_RESUME` (strict; `OMP_SESSION_RESUME_UNWRITTEN=1` for a file not known to be written): a bwrap clone gets the host path of the newest session, a Kubernetes clone the in-pod path of the session its runtime last reported (or an explicitly picked stored session), and a first start gets none.

## Rewinding, editing, retrying and forking

A prompt's Edit & resend and Retry turn rewind the transcript past that prompt in the same session file and keep the old path as a branch, so the previous conversation is still in the session tree. Both stop a running response first and discard the messages queued behind it. Edit & resend puts the prompt back in the composer unsent; Retry turn sends it again at once, and is refused while the composer holds an unsent draft. A finished rewind shows a toast with Undo for ten seconds, which moves the leaf back to where it was (and restores the draft the rewind replaced).

Rewind to here… opens the session tree at the selected turn. Picking any entry rewinds the leaf in the same file, stops a running response and discards queued input, and offers the same Undo. Session-tree asks reopen: picking a recorded `ask` answer opens its form again and branches the fresh answer. Fork from here copies the conversation up to the selected message into a new session file; the old file stays on disk and `/resume` returns to it. `/fork` copies the whole session the same way and stays attached to the new file. A rewind cannot move while a turn sent after it runs; the Undo says so and leaves that turn alone.

## Images and pages in replies

An assistant reply can show a picture or a web page inline: an `<img src="…" alt="…">` or `<iframe src="…" title="…"></iframe>` alone on its line, optionally with `width` and `height` in px, %, vw, vh, ch or em (one side alone keeps the aspect ratio). The model is told it may do this by the Render Embedded Images and Pages row (`tui.renderEmbeds`, on by default; Settings, Appearance). The row also decides whether the web draws such lines: turning it off stops the invitation (the next prompt rebuild, live) and shows those tags as plain sanitized HTML, as before. Subagents are never told. The advertisement is a block of its own at the end of the system prompt, so the context view keeps attributing the SDK's own blocks.

- An `http(s)` image or page loads from its address; a `data:` image loads as it is. A path, relative to the session's working directory or absolute, loads through the session's download route (`/ctl/sessions/<id>/download?path=…&inline=1`) inside the same realpath jail as downloads. That route serves only image and `.html` files inline, always with a `Content-Security-Policy: sandbox` answer, and it serves a page only to a frame of the app itself (`Sec-Fetch-Dest: iframe` from the same origin, else 403). An image opened as a document (its link) is answered as a download, never inline. Pictures of one reply load one at a time (sessions take turns) and queue for the fleet's transfer slots rather than failing, a file over 16 MiB or a transfer past 30 seconds is cut off, and a repeat load answers 304 when the file has not changed.
- A page is shown in a sandboxed frame without `allow-same-origin`: it can run its own scripts, but it has no access to the app's cookies, storage or session, and it cannot navigate the app. Its CSP stops it fetching anything from the network or loading files next to it, but a page can still navigate its own frame, so treat a local page as you would open any HTML file. A page on another site loads only when you press Load page; a local page loads when the reply settles, up to three per reply, and the rest wait for the button too.
- Every embed keeps a link that opens it in a new tab (a local page's link downloads the file). A picture that fails to load (not found, blocked, not an image) falls back to that link and its alt text. A page a site refuses to frame shows the browser's own blocked-page notice; the link under it still opens the page.
- Model markup can never style anything: `<style>` and `style=` are removed from every rendered message. An embed line draws when the block after it starts, so a tag still being streamed never shows as half a tag; pages mount once the reply has settled, never while it streams.

## Attachment citations

A reply can cite what you sent with the reference the session bound at submission: `$$IMG1$$` (image), `$$VID1$$` (video), `$$AUD1$$` (audio), `$$ATT1$$` (a pasted block kept as an attachment) and `$$MDL1$$` (a tagged model). The web draws each as a chip instead of the raw token, added after the reply's HTML has been sanitized: hovering previews the image, the pasted block or the model's exact selector, and clicking an image chip opens it full size in the lightbox. A reference with no matching attachment on the branch stays as literal text, as does a token inside a code span or fence.

A prompt written with rich text keeps the chips the composer showed: attached images, kept pastes (click to expand), model tags, skills, mentions and secrets appear inline in the user message. Images drawn as inline chips are not repeated in the thumbnail row below the text; a prompt sent without rich text keeps that row.

## Scheduled prompts and saved secrets

Prompts scheduled in the terminal with `/schedule <2h30m|14:05|reset> <prompt>` are kept in the session file and sent as a normal user turn when due, including when the session is resumed by omp-web. `/schedule` in the web lists them with a countdown and cancels one or all; scheduling a new prompt remains a terminal command.

`/secrets` lists saved secrets (`@s:<id>`, in the OS keychain or `agent.db` when it is unavailable) and session-only ones (`#<n>`), adds one through a hidden value field, and removes either kind. A value is sent once to the session and is never shown or returned again. The Hide Secrets setting (`secrets.enabled`, Settings, Providers, Privacy; `off`, `auto` or `on`) decides whether new secrets can be added and how much the session scans.

## Agents in other omp instances

With Cross-Instance Agent Messaging on (`task.crossInstance`, on by default; Settings, Tasks, Subagents), a session joins the agent mesh, as an interactive omp terminal session does. Every omp instance bound to the same directory (another web session of it, or omp in a terminal there) is listed to the model at `agent://peers`, and `agent://peers?all` lists the instances of every project; `agent://<pid>/<id>` reads one of its agents' output and writing `agent://<pid>` messages its main agent, in any project. A message from another instance shows in the transcript as an agent message from that instance's pid (`<pid>`, or `<pid>/<id>` for one of its subagents). Turning the row off leaves the mesh at once, and so does stopping the session.

The mesh runs through the per-user omp daemon (its socket and token live in `~/.omp/run/daemon`, in `$XDG_STATE_HOME/omp/run/daemon` when that `omp` directory exists, or in `OMP_DAEMON_DIR`), one room per real path of the directory: `agent://peers` lists only that directory's instances, so a worktree is listed apart from the main checkout, while `agent://peers?all` and `agent://<pid>` reach any instance on the same daemon. A clone's session runs with its workspace's private home as `HOME`, so a bwrap, Kubernetes or host clone reaches only a daemon inside that home and never the operator's instances. That daemon ends with the clone: bwrap and Kubernetes take it down with the sandbox, and stopping or deleting a host clone stops it before the stop completes. Without a reachable daemon (an unwritable state directory, for instance) the mesh stays empty and a message to another instance fails with that reason; the session keeps working.

## Session modes and sampling

The composer's `/precise [prompt]` toggles precise mode for the attached session: while it is on, a turn that stops with detected cut corners continues automatically, up to three corrections. A prompt sent with the command becomes the first turn. The status bar shows a Precise mode badge while it is on; click it to leave. Precise mode excludes plan, vibe and goal mode, and the session refuses it with the conflicting mode's name.

Settings, This Session carries the live controls: Fast Mode and Ultrafast toggles (Ultrafast is the OpenAI family's tier above Fast, and a model that cannot run it keeps its tier) plus Temperature, Top P and Top K. The sampling fields write a session-scoped override, not a saved setting: the saved value shows as the placeholder while a field is empty, Default clears the override, and the session transcript keeps the override for later resumes. The terminal's `/sampling` command accepts the same values.

## The session process

`omp-web session` runs one session process (one process, one bound directory, one live agent session, wire API only, no web UI). The fleet spawns sessions with the default local template. Callback URLs must be https, except loopback http, which the fleet enables for its own loopback bind (the session reads `callback.allowHttp` from its `--fleet-stdin` payload). Non-loopback fleet service requires browser authentication. A standalone session (started without `--fleet-stdin`) also serves the browser socket itself on `GET /ws` for direct clients: loopback peers need no token but a cross-site dial (foreign `Host`, `Origin` or `Sec-Fetch-Site`) is closed 4403, and an off-loopback client passes the token as the `token` query parameter or an `Authorization: Bearer` header. A fleet-managed session binds no listener.

Local sessions are not mirrored: their transcripts stay on this host (`OMP_SESSION_LOG_MIRROR=0`).

Session processes are disposable; the durable truth is the session `.jsonl` transcript on disk.
