# Publishing to the community directory

These are the steps for listing Lorebook in Obsidian's community plugin directory. Replace `OWNER` with the GitHub account that holds the repository.

## Why the theme is inside the plugin

Obsidian's plugin directory and theme directory each expect a `manifest.json` at the root of the repository, and the two files have different fields. One repository cannot hold both at the root. So the theme is packed into the plugin as `styles.css`. Obsidian loads a plugin's `styles.css` on its own while the plugin is enabled, and the fonts are embedded in that file, so one install gives the whole result.

## Before you start

- `manifest.json` has `id` `lorebook`, the version you are about to release, and `minAppVersion`.
- `versions.json` maps that version to the same `minAppVersion`.
- Run `node scripts/build.js` to regenerate `main.js` and `styles.css` from `src/` and `styles/`. Then run `node test/smoke.js`.
- `README.md` describes what the plugin does, its network use and what it writes to notes. Reviewers read it.

## Steps

1. Commit everything and push to the default branch of `OWNER/lorebook-obsidian`.
2. Create a release whose tag is exactly the version in `manifest.json`, for example `1.1.0`, with no leading `v`. Pushing the tag is enough: `.github/workflows/release.yml` runs the smoke test, checks `styles.css`, and creates the release with `main.js`, `manifest.json` and `styles.css` attached.

   ```
   git tag 1.1.0
   git push origin 1.1.0
   ```

3. Open the release on GitHub and check that the three files are attached.
4. Fork `obsidianmd/obsidian-releases`.
5. In your fork, add an entry at the end of `community-plugins.json`:

   ```json
   {
     "id": "lorebook",
     "name": "Lorebook",
     "author": "Lorebook contributors",
     "description": "Worldbuilding for fictional worlds: a parchment chronicle look, guided entry forms, auto-generated record blocks, two-way ties, in-world dates and song cards.",
     "repo": "OWNER/lorebook-obsidian"
   }
   ```

   The values must match `manifest.json`.
6. Open a pull request against `obsidianmd/obsidian-releases` and fill in its checklist.
7. Wait for the review and answer any requests. The bot checks the entry first, and a person reviews the code later. This can take weeks.

## What reviewers look at

- The `id` must not contain "obsidian", and must match between `manifest.json` and the directory entry.
- The description must be short (under 250 characters), must not start with "This plugin", and must say what the plugin does.
- The README must disclose network use, writes to files, and anything unusual. See "Network use and writes" in the README.
- The release tag must match the version in `manifest.json`, and the release must have `main.js` and `manifest.json` attached. Lorebook also attaches `styles.css`.
- The code must not use hidden telemetry, and must not load code from the network.
- Because the look overrides the colours of the active theme, say so in the README. It is there.

## Later releases

1. Change `version` in `manifest.json`, and add the same version with its `minAppVersion` to `versions.json`.
2. Commit, then push a tag equal to the new version. The workflow publishes the release. The directory picks up new releases from the repository, so you do not open another pull request.
