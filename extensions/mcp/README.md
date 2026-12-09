Connects the MCP servers in `mcpServers` and lets agents use their tools through one `mcp` tool; the status line shows how many are connected.

## Settings

`mcpServers` takes the same shape as Claude Desktop and Cursor, so a server's config pastes in. Put it in `~/.ultimate/settings.json`, or in a project's `.ultimate/settings.json`:

```json
{
  "mcpServers": {
    "files": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "/path/to/folder"]
    },
    "my-server": {
      "type": "http",
      "url": "https://example.com/mcp",
      "headers": { "Authorization": "Bearer ${MY_SERVER_TOKEN}" }
    }
  }
}
```

- **stdio:** `command`, optional `args`, `env` and `cwd` (default: the project root). The server inherits Ultimate's environment plus `env`.
- **Streamable HTTP:** `url` and optional `headers`. The legacy SSE transport is not supported.
- **Secrets:** `${NAME}` in `args`, `env`, `url` or `headers` is replaced by the secret `NAME` from the Secrets panel (⌘K → Secrets). Never write a token inline. Each such name is declared as a secret, so the Secrets panel lists it, set or missing, with the servers using it. A missing secret fails that server with its name and an Add button; saving it there connects the server again.
- **Precedence:** user and project servers merge by name; a project entry replaces a user entry of the same name. Project servers run commands, so they load only once the project's setup is trusted (`host.projectSettings()` is empty before).
- `"disabled": true` leaves a server out.
- **Per person, per project:** the popover's switch turns a server off for the current project, and its pin runs it only in the projects you pin it in. Both go to `~/.ultimate/mcp.json`, keyed by server name and the project's main checkout, never into a settings file: `{ "servers": { "files": { "only": ["/path/to/my-app"] }, "my-server": { "off": ["/path/to/other-app"] } } }`. A switch reloads only this extension (`host.reloadSelf()`), not the web UI; a hand edit of the file applies at the next reload. A server that is off in a project is listed there as `off` and is not in the agents' `mcp` tool.

Saving either settings file reconnects every server.

## OAuth sign-in

An HTTP server without an `Authorization` header in its `headers` may be behind OAuth. When it answers 401 and no stored token works, it is `needs-sign-in`: it does not retry, and the agents' `mcp` tool says the user signs in from the chip. Its row's **Sign in** opens the authorization server in a new tab (pi-mcp's `@earendil-works/pi-mcp/oauth`: discovery from the `WWW-Authenticate` challenge, PKCE, a token refresh before expiry and after a 401).

- **Client:** sign-in identifies as pi's public client, the Client ID Metadata Document `https://pi.dev/oauth/client.json`, so the consent page names pi. An authorization server that does not support those documents falls back to dynamic client registration.
- **Redirect:** that document lists only loopback redirect URIs, so each sign-in listens on `http://127.0.0.1:<free port>/callback/…` of the machine Ultimate runs on, in the process of that project's instance, until it completes or the instance stops. In a browser on that machine the redirect completes it. On a phone or another device the redirect lands on a page that does not load: paste its address into the row's field and press **Finish** (`completeSignIn`), which checks its path and `state` before exchanging the code.
- **Tokens:** `~/.ultimate/mcp-auth.json` (mode 0600), keyed by server name and URL, shared by every project's instance; never in a transcript, document or action result. Refreshes take a lock per server in `~/.ultimate/mcp-auth-locks/`, so two instances never spend one rotating refresh token. **Sign out** (`signOut`) deletes the server's entry and connects again.

Actions: `signIn {name}` → `{url}` (no `url` when stored tokens were refreshed instead), `completeSignIn {name, redirectUrl}` and `signOut {name}` → every server's state.

## Tool

`mcp {server}` lists a server's tools with their input schemas; when they would not fit in one tool result (50 KB or 2000 lines), it lists only the names and says to pass `match`. `mcp {server, match}` lists only the tools whose names match that regex (case-insensitive; a leading `(?i)` is ignored). `mcp {server, tool, args}` calls one and returns its text and images. A result the server marks as an error comes back as a tool error. An error the server raises for bad arguments carries the tool's input schema. A failed call to a tool the server does not list (a guessed name, a gateway backend's included) lists the server's tools again and carries their names: those sharing the guess's prefix (`gws_` for `gws_docs_get`), most shared words first, at most 30, with the `match` that lists the rest. The tool's description names the configured servers, so the prompt changes only when the configuration does, however many tools they have. In codemode, `tools.mcp(...)` runs many calls and filters their results.

Every agent that inherits tools gets `mcp`, and @ultimate lists it in `agents/ultimate.md`. Agents with an explicit `tools` list add it there.

Calls are `replay: 'unsafe'`: a call interrupted by a restart is reported as interrupted, never sent again. A call times out after 10 minutes without progress from the server. A call the server refuses with HTTP 429 (rate limited), or one the agent aborts, comes back as a tool error and keeps the connection.

## Lifecycle

Servers connect when the server opens, each on its own: a failing one never blocks another or a turn. A failure or a dropped connection retries after 5 s, doubling up to 5 minutes. The servers close (stdio: the whole process group) when the extension reloads or Ultimate stops. A server's `tools/list_changed` notification refreshes its tool list.

## UI

The status line's `mcp 2/3` chip counts connected out of configured servers, turns red while one failed, and is hidden when none is configured. Its popover lists each server with its transport, source, state or tool count, the error and the next retry, an only-here pin, a reconnect button, an on/off switch and, for OAuth, Sign in, the paste field and Sign out; it counts only servers that are on, and reads `mcp off` when all are off. The Extensions panel's `mcp` row lists the same servers when opened.

Actions: `status` → every server's state; `reconnect {name}` → connects one again and returns the states; `choose {name, enabled}` switches one on or off for this project and `choose {name, only}` runs it only here (`true`) or everywhere again (`false`).
