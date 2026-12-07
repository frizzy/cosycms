# Backups, history and trash

Three safety nets, from the smallest to the largest.

## History

Every save keeps a copy of the draft as it was. Open **History** on an entry to compare any version with the current one and restore it.

Settings, History sets how many versions are kept per entry. Lowering the limit removes the extra copies right away. The Activity list, which records who changed what, is never trimmed.

## Trash

Deleting an entry moves it to **Trash**, where it can be restored. Entries are removed for good after the number of days set in Settings, History. An entry that other entries use can't be deleted until nothing uses it.

## Backups

The server runs a nightly job that saves the database, uploaded images and secrets, and reports back to Settings, Backups. A backup that failed or didn't happen shows up in Notifications.

Copies kept only on the server are lost with it, so choose a second place in Settings, Backups, Off-server copy: Cloudflare R2, or another computer over SSH. Each night's backup is sent there, encrypted before it leaves the server. The repository password is shown once. Keep it somewhere outside the server, such as a password manager. Without it the copies can't be read, even by you.

For SSH, the server signs in with a key of its own. Press **Test** once to make it, add the public key shown to `~/.ssh/authorized_keys` for that user on the destination, and test again.

## Also worth knowing

- Unsaved text in the editor is kept in your browser, and offered back if you close the tab by mistake.
- Deleting and some other actions show an **Undo** for a few seconds.
- Press **?** anywhere to see the keyboard shortcuts.
