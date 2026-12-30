# Client Runtime

Shared non-rendering client behavior for web, desktop, and mobile. Public APIs are organized by
package subpath (`exports` in [`package.json`](./package.json)); the package intentionally has no
root export and no React dependencies.

## Dependency direction

Platform applications provide `platform` services. `connection` composes those
capabilities with `authorization`, `relay`, and `rpc` to supervise environment
sessions. Independent `state` modules consume the connection registry and expose
focused state or Atom constructors to application-owned runtimes.

The `voice-input` controller accepts capture callbacks and a selected `VoiceTranscriber`.
Preparation binds transcription to its implementation and resolved locale; one cancellation
signal covers both operations. Applications provide recorder events, permissions, native
transcription implementations, and presentation.

Applications should import the narrowest relevant subpath. There is no broad
`state` export: use domain paths such as `state/shell`, `state/threads`,
`state/terminal`, or `state/vcs`. Subpath indices and explicitly exported domain
files are public API boundaries; all other files remain implementation details.
