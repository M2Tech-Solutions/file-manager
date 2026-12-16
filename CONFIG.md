# Configuring file-manager with the user

You are configuring the `file-manager` open-bot plugin on this desktop for the user.

## What this plugin needs

- Nothing to work out of the box: the plugin opens a Windows-11-style file
  explorer over a root directory of the desktop (default: `/home/agent/workspace`,
  the workspace the assistant already uses for deliverables).
- One optional setting: a different root directory if the user wants the
  explorer to start elsewhere on this desktop.

## Settings

Change with `ob-plugin settings file-manager KEY=value` (or the Plugins page).

| key | type | default | what to ask the user |
| --- | ---- | ------- | -------------------- |
| root | string | /home/agent/workspace | Ask for an absolute directory path on this desktop to use as the explorer's root. The directory does not need to exist yet at install time; if it is missing, the plugin falls back to the default workspace. All listing, upload, download, copy, move, rename and delete operations are confined to this directory. |

## Vault keys

None — this plugin needs no API keys or secrets. It only reads and writes
files on this desktop inside the configured root.

## Language

The UI language follows the dashboard automatically (Config page → Langue):
French or English, read from the `x-open-bot-language` header on proxied
requests. No manual configuration.

## Walkthrough

1. Ask the user whether the default root (the workspace) is fine, or which
   directory they want as the explorer's root.
2. If they choose another one, set it: `ob-plugin settings file-manager root=/absolute/path`.
3. No restart is needed: the root is re-read on every request.

## Verify

- Open the dashboard's Fichiers tab: the explorer shows the root directory's
  content; create a test folder, import a small file by drag-and-drop, then
  delete both to leave the workspace clean.

## Troubleshooting

- The tab shows an error toast: the configured root may point to a directory
  that no longer exists — check the `root` setting.
- A refused path (403 in the server response): the path tried to escape the
  root directory; this is the plugin's confinement working as intended.
